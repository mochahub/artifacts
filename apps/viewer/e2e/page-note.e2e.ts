import { expect, type FrameLocator, type Page, test } from "@playwright/test";
import { auth, box, chooseMore, overflowsSideways, token } from "./helpers.ts";
import { publishFixture, publishPreparedCopy } from "./seed.ts";

// The one line under the bar (06): what a reader must know about the page, in the frame around it and
// never over it. A version published while someone reads waits for them there.
test.describe.configure({ timeout: 120_000 });

const note = (page: Page) => page.locator(".viewer-note");
const live = (page: Page): FrameLocator => page.frameLocator("iframe.live");
const top = (page: Page, selector: string) => box(page, selector).then(({ y }) => y);

test("a new version waits for the reader: the words stay put, the comment stays open, Refresh moves on", async ({
  page,
}, info) => {
  const slug = `waits-${info.project.name}`;
  publishPreparedCopy(slug, token());
  await page.goto(`/camerabuddy/${slug}/plan`);
  const block = page.locator('[data-block="phase-0/p2"]');
  await expect(block).toBeVisible();
  await chooseMore(page, "Comment");
  await block.click();
  const sheet = page.getByRole("dialog", { name: "New comment" });
  await sheet.getByLabel("Comment").fill("Half a thou");
  const before = await top(page, '[data-block="phase-0/p2"]');

  publishPreparedCopy(slug, token(), true);
  await expect(note(page)).toHaveText(/Claude published v3\. You're reading v1\.\s*Refresh$/);
  expect(Math.abs((await top(page, '[data-block="phase-0/p2"]')) - before)).toBeLessThan(2);
  await expect(sheet.getByLabel("Comment")).toHaveValue("Half a thou");
  await expect(page.getByText("a faster live view")).toHaveCount(0);
  // Under the bar and above the page, one line high, on the smallest phone too.
  const bar = await box(page, ".viewer-bar");
  expect(await box(page, ".viewer-note")).toMatchObject({ x: bar.x, y: bar.bottom, h: 44, right: bar.right });
  expect(await overflowsSideways(page)).toBe(false);
  const words = note(page).locator("> span");
  expect(await words.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await note(page).getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByText("a faster live view")).toBeVisible();
  await expect(note(page)).toBeHidden();
});

test("a decision is about the version on screen, not one published meanwhile", async ({ page }, info) => {
  const slug = `decides-${info.project.name}`;
  publishPreparedCopy(slug, token());
  await page.goto(`/camerabuddy/${slug}/plan`);
  await expect(page.locator('[data-block="phase-1"]')).toBeVisible();
  publishPreparedCopy(slug, token());
  await expect(note(page)).toContainText("published v2.");
  await chooseMore(page, "Approve or request changes");
  const sheet = page.getByRole("dialog", { name: "Decide on v1" });
  const [sent] = await Promise.all([
    page.waitForRequest((request) => request.url().endsWith("/decisions") && request.method() === "POST"),
    sheet.getByRole("button", { name: "Approve" }).last().click(),
  ]);
  expect(sent.postDataJSON()).toMatchObject({ version: 1, kind: "approved" });
  await expect(sheet).toHaveCount(0);
  // Still the one that was read.
  await expect(note(page)).toContainText("You're reading v1.");
  const found = await page.request.get(`/api/artifacts/by-slug/camerabuddy/${slug}`, { headers: auth() });
  expect((await found.json()).decision).toMatchObject({ version: 1, kind: "approved" });
});

test("a free-form page is told once, and loads once on Refresh", async ({ page }, info) => {
  const slug = `told-${info.project.name}`;
  publishFixture("micro-app-poll", slug, token());
  let tokens = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/content-token")) tokens += 1;
  });
  await page.goto(`/demo/${slug}/poll`);
  await expect(live(page).getByRole("heading", { name: "Which direction?" })).toBeVisible();
  await live(page)
    .locator("body")
    .evaluate(() => {
      const count = window as unknown as { resized: number };
      count.resized = 0;
      addEventListener("resize", () => {
        count.resized += 1;
      });
    });
  const resized = () =>
    live(page)
      .locator("body")
      .evaluate(() => (window as unknown as { resized: number }).resized);
  const loads = tokens;

  publishFixture("micro-app-poll", slug, token());
  await expect(note(page)).toContainText("published v2.");
  const line = await box(page, ".viewer-note");
  expect(await box(page, "iframe.live")).toMatchObject({
    y: line.bottom,
    bottom: page.viewportSize()?.height,
  });
  // Another version while it is showing changes the words and nothing else.
  publishFixture("micro-app-poll", slug, token());
  await expect(note(page)).toContainText("published v3.");
  expect(await resized()).toBe(1);
  expect(tokens).toBe(loads);

  const reads: string[] = [];
  page.on("frameattached", () => reads.push("frame"));
  await note(page).getByRole("button", { name: "Refresh" }).click();
  await expect(note(page)).toBeHidden();
  await expect(live(page).getByRole("heading", { name: "Which direction?" })).toBeVisible();
  expect(tokens).toBe(loads + 1);
  expect(reads).toHaveLength(1);
});

test("an older version says which one it is, on every kind of page, and opens the latest", async ({
  page,
}, info) => {
  const slug = `older-${info.project.name}`;
  publishPreparedCopy(slug, token(), true);
  for (const [address, area] of [
    ["mocks?v=1", ".cv"],
    ["plan?v=1", ".article"],
  ] as const) {
    await page.goto(`/camerabuddy/${slug}/${address}`);
    await expect(page.locator(area)).toBeVisible();
    await expect(note(page)).toHaveText(/^You're reading v1\. The latest is v2\.\s*Open v2$/);
    expect((await box(page, area)).y).toBe((await box(page, ".viewer-note")).bottom);
  }
  await note(page).getByRole("link", { name: "Open v2" }).click();
  await expect(page).toHaveURL(new RegExp(`/camerabuddy/${slug}/plan$`));
  await expect(page.getByText("a faster live view")).toBeVisible();
  await expect(note(page)).toBeHidden();
  // The version it is on is the latest, however the address names it.
  await page.goto(`/camerabuddy/${slug}/plan?v=2`);
  await expect(page.locator('[data-block="phase-1"]')).toBeVisible();
  await expect(note(page)).toBeHidden();
});
