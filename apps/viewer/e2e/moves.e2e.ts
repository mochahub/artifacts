import { expect, type Page, type Route, test } from "@playwright/test";
import { box, token } from "./helpers.ts";
import { publishFixture, publishPreparedCopy } from "./seed.ts";

// A move inside the viewer goes from one page to the next with nothing in between (06): the page that is
// up stays until the new one can be drawn whole.
test.describe.configure({ timeout: 120_000 });
// The answers are held back here, not in the worker's cache.
test.use({ serviceWorkers: "block" });

const top = (page: Page, selector: string) => box(page, selector).then(({ y }) => y);

/** Holds back every answer to `glob` until let go. */
async function holdBack(page: Page, glob: string | RegExp) {
  let waiting: Route[] = [];
  let open = false;
  await page.route(glob, (route) => {
    if (open) return route.continue();
    waiting.push(route);
  });
  return {
    held: () => waiting.length,
    async release() {
      open = true;
      for (const route of waiting) await route.continue();
      waiting = [];
    },
  };
}

/** Notes, once a frame, whenever the page area stands empty or shows the grey lines of a page to come. */
const watchForGaps = (page: Page) =>
  page.evaluate(() => {
    const seen = window as unknown as { gaps: string[] };
    seen.gaps = [];
    const look = () => {
      const area = document.querySelector(".page-area, .main");
      if (document.querySelector(".ph-page")) seen.gaps.push("placeholder");
      else if (!area?.textContent?.trim() && !area?.querySelector(".proto")) seen.gaps.push("empty");
      else if (area.querySelector(".article") && !area.querySelector("[data-block]"))
        seen.gaps.push("no words");
      requestAnimationFrame(look);
    };
    look();
  });
const gaps = (page: Page) => page.evaluate(() => (window as unknown as { gaps: string[] }).gaps);

test("from Home, and from page to page, the one that is up stays until the next has its words", async ({
  page,
}, info) => {
  const slug = `moving-${info.project.name}`;
  publishFixture("linked-pages", slug, token());
  await page.goto("/demo");
  const link = page.locator(`a[href^="/demo/${slug}"]`).first();
  await expect(link).toBeVisible();
  await watchForGaps(page);
  const text = await holdBack(page, "**/v/*/article/*");
  // A free-form page first: no article text is asked for.
  await link.click();
  await expect(page.frameLocator("iframe.live").getByRole("heading").first()).toBeVisible();

  await page.frameLocator("iframe.live").getByRole("link", { name: "Notes" }).click();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/notes$`));
  await expect.poll(text.held).toBeGreaterThan(0);
  await expect(page.locator("html")).toHaveAttribute("data-opening", "");
  await expect(page.locator("iframe.live")).toBeVisible();
  await expect(page.locator(".article")).toHaveCount(0);
  await text.release();
  await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-opening");
  expect(await gaps(page)).toEqual([]);
});

test("from one article to another: no gap, at the top, and Back is where it was", async ({ page }, info) => {
  const slug = `nexts-${info.project.name}`;
  publishPreparedCopy(slug, token());
  await page.goto("/camerabuddy/roadmap/plan");
  await expect(page.locator('[data-block="phase-1"]')).toBeVisible();
  await page.evaluate(() => scrollTo(0, 500));
  await watchForGaps(page);
  const text = await holdBack(page, "**/v/*/article/*");
  await page.evaluate((href) => {
    const link = document.createElement("a");
    link.href = href;
    link.textContent = "The next one";
    link.id = "next-one";
    document.querySelector(".article")?.prepend(link);
  }, `/camerabuddy/${slug}/plan`);
  await page.locator("#next-one").evaluate((link: HTMLElement) => link.click());
  await expect.poll(text.held).toBeGreaterThan(0);
  // Still the first article, where it was being read, under its own name.
  await expect(page.locator("#next-one")).toHaveCount(1);
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(400);
  await text.release();
  await expect(page.locator("#next-one")).toHaveCount(0);
  await expect(page.locator('[data-block="phase-1"]')).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/camerabuddy\/roadmap\/plan$/);
  await expect(page.locator('[data-block="phase-1"]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(400);
  expect(await gaps(page)).toEqual([]);
});

test("a move to a page that doesn't come says so there, with a way on", async ({ page }, info) => {
  const slug = `moving-fail-${info.project.name}`;
  publishPreparedCopy(slug, token());
  await page.goto("/camerabuddy");
  await page.route("**/v/*/article/*", (route) => route.fulfill({ status: 503, body: "" }));
  await page.locator(`a[href^="/camerabuddy/${slug}"]`).first().click();
  await expect(page.getByText("Couldn't load this.")).toBeVisible();
  await page.unrouteAll();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator('[data-block="phase-1"]')).toBeVisible();
});

test("an article is read without waiting for the version before it, and nothing moves when that comes", async ({
  page,
}, info) => {
  const slug = `changed-${info.project.name}`;
  publishPreparedCopy(slug, token(), true);
  const before = await holdBack(page, "**/v/1/article/*");
  await page.goto(`/camerabuddy/${slug}/plan`);
  const block = page.locator('[data-block="phase-0/p2"]');
  await expect(block).toBeVisible();
  const line = page.locator(".article .chg-line");
  await expect(line).toHaveText("Changed since v1.");
  await page
    .locator(".article figure img")
    .first()
    .evaluate((img: HTMLImageElement) => img.decode());
  const at = await top(page, '[data-block="phase-0/p2"]');
  await expect.poll(before.held).toBe(1);
  await before.release();
  await expect(line).toHaveText(/^Changed in \d+ places? since v1\.\s*Show$/);
  expect(Math.abs((await top(page, '[data-block="phase-0/p2"]')) - at)).toBeLessThan(1);

  await line.getByRole("button", { name: "Show" }).click();
  await expect(page.locator(".article [data-block] ins.chg").first()).toBeInViewport();
  await line.getByRole("button", { name: "Hide" }).click();
  await expect(page.locator(".article :is(ins, del).chg, .article .chg-gone")).toHaveCount(0);
});

test("Refresh keeps the version being read until the newer one is here, or for good", async ({
  page,
}, info) => {
  const slug = `refreshes-${info.project.name}`;
  publishPreparedCopy(slug, token());
  await page.goto(`/camerabuddy/${slug}/plan`);
  await expect(page.locator('[data-block="phase-1"]')).toBeVisible();
  publishPreparedCopy(slug, token(), true);
  const note = page.locator(".viewer-note");
  const refresh = note.getByRole("button", { name: "Refresh" });
  await expect(refresh).toBeVisible();
  await watchForGaps(page);
  // None of it, then only its words missing, then words that never answer. What did come is kept.
  const fail = (route: Route) => route.fulfill({ status: 503, body: "" });
  for (const [glob, how] of [
    [/\/versions\/3$|\/v\/3\/article\//, fail],
    ["**/v/3/article/*", fail],
    ["**/v/3/article/*", () => {}],
  ] as const) {
    await page.route(glob, how);
    await refresh.click();
    await expect(page.locator("html")).not.toHaveAttribute("data-opening", { timeout: 12_000 });
    await expect(note).toContainText("published v3.");
    await expect(page.locator('[data-block="phase-1"]')).toBeVisible();
    await expect(page.getByText("a faster live view")).toHaveCount(0);
    await page.unrouteAll();
  }
  await refresh.click();
  await expect(page.getByText("a faster live view")).toBeVisible();
  await expect(note).toBeHidden();
  expect(await gaps(page)).toEqual([]);
});

test("a press with no network says so, under the bar and on the page", async ({ page }, info) => {
  const slug = `press-offline-${info.project.name}`;
  publishPreparedCopy(slug, token());
  await page.goto("/camerabuddy");
  const link = page.locator(`a[href^="/camerabuddy/${slug}"]`).first();
  await expect(link).toBeVisible();
  await page.context().setOffline(true);
  await link.click();
  await expect(page.getByText("Couldn't load this.")).toBeVisible();
  await expect(page.locator(".viewer-note")).toHaveText("You're offline.");
  await page.context().setOffline(false);
  await expect(page.locator(".viewer-note")).toBeHidden();
});

test("a link pressed twice while its page is on its way is one step back", async ({ page }, info) => {
  const slug = `twice-${info.project.name}`;
  publishPreparedCopy(slug, token());
  await page.goto("/camerabuddy");
  const link = page.locator(`a[href^="/camerabuddy/${slug}"]`).first();
  await expect(link).toBeVisible();
  const text = await holdBack(page, "**/v/*/article/*");
  const before = await page.evaluate(() => history.length);
  await link.dblclick();
  await expect.poll(text.held).toBeGreaterThan(0);
  await link.click();
  await text.release();
  await expect(page.locator('[data-block="phase-1"]')).toBeVisible();
  expect(await page.evaluate(() => history.length)).toBe(before + 1);
  await page.goBack();
  await expect(page).toHaveURL(/\/camerabuddy$/);
});
