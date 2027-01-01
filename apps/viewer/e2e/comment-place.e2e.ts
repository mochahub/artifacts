import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { auth, chooseMore, token } from "./helpers.ts";
import { publishFixture } from "./seed.ts";
import { BASE_URL } from "./stack.ts";

test.describe.configure({ timeout: 120_000 });

// Words that wrap sooner in a narrower frame, so a side sheet opening pushes everything below them down.
const WORDS = "<p>The keeper climbs the stairs again and lights the lamp before the fog comes in.</p>".repeat(
  60,
);
const LONG = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width">
<style>html { scroll-behavior: smooth } section { height: 700px } #box { height: 300px; overflow: auto }</style></head><body>
<h1 data-anchor="title">Film</h1>${WORDS}
<section data-anchor="spread">Spread</section>${WORDS}
<div id="box"><div style="height: 2000px"></div><p data-anchor="row">A row in a list</p><div style="height: 2000px"></div></div>${WORDS}
<details><summary>More</summary><p data-anchor="tucked">Tucked away</p></details>${WORDS}
</body></html>`;
const DECK = `<!doctype html><html lang="en"><body>
<section data-anchor="one">First</section><section data-anchor="two" hidden>Second</section>
<script>document.addEventListener("artifacts:show", (event) => {
  for (const slide of document.querySelectorAll("section")) slide.hidden = slide !== event.target;
});</script></body></html>`;
const NOTES = `# Notes\n\n${Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1} about the lamp.`).join("\n\n")}\n`;

async function publish(page: Page, slug: string) {
  publishFixture("linked-pages", slug, token(), (dir) => {
    writeFileSync(join(dir, "index.html"), LONG);
    writeFileSync(join(dir, "making.html"), DECK);
    writeFileSync(join(dir, "notes.md"), NOTES);
  });
  const { id } = await (await page.request.get(`/api/artifacts/by-slug/demo/${slug}`)).json();
  const headers = { ...auth(), Origin: BASE_URL };
  return async (body: string, pageKey: string, anchor: object) => {
    const posted = await page.request.post(`/api/artifacts/${id}/threads`, {
      headers,
      data: { pageKey, anchor, body, version: 1 },
    });
    expect(posted.ok(), await posted.text()).toBe(true);
    return (await posted.json()) as { id: string; n: number };
  };
}

const dom = (path: string, y = 0.5) => ({ type: "dom", path, x: 0.5, y, scroll: 0 });

/** Opens a comment from the list. */
async function open(page: Page, body: string, docked = false) {
  if (!docked) await chooseMore(page, "View comments");
  const list = page.getByRole(docked ? "complementary" : "dialog", { name: "Comments" });
  await list.getByText(body).click();
  await expect(page.getByRole("dialog", { name: /^Comment \d+$/ })).toContainText(body);
}

/** In the part of the page the reader can see: below the bar, and on a phone above the comment's sheet. */
async function expectInView(page: Page, place: Locator, phone: boolean) {
  await expect(async () => {
    const at = await place.boundingBox();
    const bar = await page.locator(".viewer-bar").boundingBox();
    const sheet = await page.getByRole("dialog", { name: /^Comment \d+$/ }).boundingBox();
    if (!at || !bar || !sheet) throw new Error("not on screen");
    const middle = at.y + at.height / 2;
    expect(middle).toBeGreaterThan(bar.y + bar.height);
    expect(middle).toBeLessThan(phone ? sheet.y : (page.viewportSize()?.height ?? 0));
  }).toPass({ timeout: 5000 });
}

const close = (page: Page) =>
  page
    .getByRole("dialog", { name: /^Comment \d+$/ })
    .getByRole("button", { name: "Close" })
    .click();

test("opening a comment from the list scrolls a free-form page to it @smoke", async ({ page }, info) => {
  const phone = info.project.name === "iphone";
  const slug = `place-${info.project.name}`;
  const post = await publish(page, slug);
  const spread = await post("This area feels empty", "film", dom("spread", 0.9));
  const row = await post("Which row", "film", dom("row"));
  const tucked = await post("Hidden detail", "film", dom("tucked"));
  const top = await post("The title", "film", dom("title"));
  const done = await page.request.post(`/api/threads/${row.id}/resolve`, { headers: { Origin: BASE_URL } });
  expect(done.ok()).toBe(true);

  await page.goto(`/demo/${slug}/film`);
  const frame = page.frameLocator("iframe.live");
  await expect(frame.getByRole("heading", { name: "Film" })).toBeVisible();
  const pin = (n: number) => page.locator(".proto-pin.active", { hasText: String(n) });
  await expect(page.getByRole("button", { name: `Comment ${top.n}` })).toBeVisible();

  await open(page, "This area feels empty");
  await expectInView(page, pin(spread.n), phone);
  await close(page);

  await open(page, "Hidden detail");
  await expect(frame.getByText("Tucked away")).toBeVisible();
  await expectInView(page, pin(tucked.n), phone);
  await close(page);

  // Resolved, and in a box that scrolls by itself.
  await chooseMore(page, "View comments");
  const list = page.getByRole("dialog", { name: "Comments" });
  await list.getByRole("button", { name: /^Resolved/ }).click();
  await list.getByText("Which row").click();
  await expectInView(page, pin(row.n), phone);
  await expectInView(page, frame.getByText("A row in a list"), phone);
});

test("a link to a comment opens a free-form page at it, and the reader can scroll away", async ({
  page,
}, info) => {
  const phone = info.project.name === "iphone";
  const slug = `place-link-${info.project.name}`;
  const post = await publish(page, slug);
  const { n } = await post("This area feels empty", "film", dom("spread", 0.9));
  await page.goto(`/demo/${slug}/film?c=${n}`);
  const pin = page.locator(".proto-pin.active");
  await expectInView(page, pin, phone);
  // The sheet takes a column from the frame on a desktop, and the words above wrap. Still there after that.
  await page.waitForTimeout(600);
  await expectInView(page, pin, phone);

  const body = page.frameLocator("iframe.live").locator("body");
  await body.evaluate(() => {
    dispatchEvent(new WheelEvent("wheel"));
    scrollTo({ top: 0, behavior: "instant" });
    document.body.append(document.createElement("hr"));
  });
  await expect(pin).toHaveCount(0);
  expect(await body.evaluate(() => scrollY)).toBe(0);
});

test("a deck turns to a comment's slide", async ({ page }, info) => {
  const slug = `place-deck-${info.project.name}`;
  const post = await publish(page, slug);
  await post("On the second slide", "making", dom("two"));
  await page.goto(`/demo/${slug}/making`);
  const frame = page.frameLocator("iframe.live");
  await expect(frame.getByText("First")).toBeVisible();
  await open(page, "On the second slide");
  await expect(frame.getByText("Second")).toBeVisible();
  await expect(page.locator(".proto-pin.active")).toBeVisible();
});

test("opening a comment scrolls an article to its words, or to the block once it's resolved", async ({
  page,
}, info) => {
  const phone = info.project.name === "iphone";
  const slug = `place-notes-${info.project.name}`;
  const post = await publish(page, slug);
  await page.goto(`/demo/${slug}/notes`);
  const words = page.getByText("Paragraph 50 about the lamp.");
  const blockKey = await words.evaluate((p) => p.closest<HTMLElement>("[data-block]")?.dataset.block);
  const quote = { exact: "about the lamp", prefix: "", suffix: "" };
  const thread = await post("Which lamp?", "notes", { type: "text", blockKey, quote });

  await page.goto(`/demo/${slug}/notes?c=${thread.n}`);
  await expectInView(page, page.locator("mark.hl"), phone);
  await page
    .getByRole("dialog", { name: /^Comment \d+$/ })
    .getByRole("button", { name: "Resolve" })
    .click();
  await expect(page.locator("mark.hl")).toHaveCount(0);

  await page.goto(`/demo/${slug}/notes?c=${thread.n}`);
  await expectInView(page, words, phone);
  await close(page);
  await page.evaluate(() => scrollTo(0, 0));
  if (phone) await chooseMore(page, "View comments");
  const list = page.getByRole(phone ? "dialog" : "complementary", { name: "Comments" });
  await list.getByRole("button", { name: /^Resolved/ }).click();
  await list.getByText("Which lamp?").click();
  await expectInView(page, words, phone);
});
