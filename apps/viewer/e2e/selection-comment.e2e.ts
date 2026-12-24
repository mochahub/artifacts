import { expect, type FrameLocator, type Page, test } from "@playwright/test";
import { chooseMore, token, watchErrors } from "./helpers.ts";
import { publishFixture } from "./seed.ts";

test.describe.configure({ timeout: 120_000 });

type Box = { x: number; y: number; width: number; height: number };

/** A paragraph well down a free-form page, so there's room above it, and its words "Daily board" selected. */
async function selectInFrame(frame: FrameLocator) {
  await frame.locator("body").evaluate((body) => {
    const paragraph = document.createElement("p");
    paragraph.id = "far";
    paragraph.style.marginTop = "320px";
    paragraph.textContent = "Every Daily board has a proven par.";
    body.append(paragraph);
    const range = document.createRange();
    range.setStart(paragraph.firstChild as Text, 6);
    range.setEnd(paragraph.firstChild as Text, 17);
    const selection = getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(range);
  });
}

/** The selected words' box in the page, from inside the frame. */
async function selectedWords(page: Page, frame: FrameLocator): Promise<Box> {
  const offset = (await page.locator("iframe.live").boundingBox()) as Box;
  const words = await frame.locator("body").evaluate(() => {
    const { x, y, width, height } = (getSelection() as Selection).getRangeAt(0).getBoundingClientRect();
    return { x, y, width, height };
  });
  return { ...words, x: words.x + offset.x, y: words.y + offset.y };
}

/** With a mouse, Comment sits above the words, over them; on a phone, below, clear of the system's menu. */
function expectBeside(button: Box, words: Box, desktop: boolean) {
  if (desktop) {
    expect(button.y + button.height).toBeLessThanOrEqual(words.y);
    expect(button.y + button.height).toBeGreaterThan(words.y - 20);
    const middle = button.x + button.width / 2;
    expect(Math.abs(middle - (words.x + words.width / 2))).toBeLessThan(2);
  } else {
    expect(button.y).toBeGreaterThanOrEqual(words.y + words.height);
  }
}

test("selecting words on a free-form page offers Comment beside them, and the comment quotes them", async ({
  page,
}, info) => {
  const errors = watchErrors(page);
  const slug = `select-${info.project.name}`;
  publishFixture("micro-app-poll", slug, token());
  await page.goto(`/demo/${slug}/poll`);
  const frame = page.frameLocator("iframe.live");
  await expect(frame.getByRole("heading", { name: "Which direction?" })).toBeVisible();
  await selectInFrame(frame);

  const button = page.locator(".selbtn");
  await expect(button).toBeVisible();
  const desktop = info.project.name === "desktop";
  await expect(button).toHaveAttribute("data-place", desktop ? "above" : "below");
  expectBeside((await button.boundingBox()) as Box, await selectedWords(page, frame), desktop);

  await button.click();
  const sheet = page.getByRole("dialog", { name: "New comment" });
  await expect(sheet.locator(".quote")).toHaveText("Daily board");
  await sheet.getByLabel("Comment").fill(`Proven how? ${info.project.name}`);
  await sheet.getByRole("button", { name: "Post" }).click();
  await expect(sheet).toHaveCount(0);
  // Anchored where the words start, so its pin is on that line.
  const pin = page.getByRole("button", { name: /^Comment \d+$/ });
  await expect(pin).toBeVisible();
  const words = await selectedWords(page, frame);
  const spot = (await pin.boundingBox()) as Box;
  expect(Math.abs(spot.y + spot.height / 2 - (words.y + words.height / 2))).toBeLessThan(words.height);
  // The poll reads votes nobody has cast yet, which answers 404.
  expect(errors.filter((error) => !error.includes("status of 404"))).toEqual([]);
});

test("with a mouse, Comment waits for the drag to end, and C comments on the selection", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "desktop");
  const slug = `drag-${info.project.name}`;
  publishFixture("micro-app-poll", slug, token());
  await page.goto(`/demo/${slug}/poll`);
  const frame = page.frameLocator("iframe.live");
  const heading = frame.getByRole("heading", { name: "Which direction?" });
  await expect(heading).toBeVisible();
  const box = (await heading.boundingBox()) as Box;
  const button = page.locator(".selbtn");

  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  // Frames go by while the button is held, and none of them shows Comment.
  await frame
    .locator("body")
    .evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(button).toHaveCount(0);
  await page.mouse.up();
  await expect(button).toBeVisible();
  // The heading is just under the bar, so Comment goes below it.
  await expect(button).toHaveAttribute("data-place", "below");

  // Focus is in the frame after the drag: its C reaches the viewer, which comments on the words.
  await page.keyboard.press("c");
  const sheet = page.getByRole("dialog", { name: "New comment" });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(".quote")).not.toBeEmpty();
  await expect(page.getByText("Tap where your comment goes")).toHaveCount(0);

  // Closed without a comment, the box gives focus back to the page: its own keys work again.
  await expect(sheet.getByLabel("Comment")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page.locator("iframe.live")).toBeFocused();
});

test("on desktop, comments on a free-form page open on the right, beside the page", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "desktop", "the side panel is desktop only");
  const slug = `side-${info.project.name}`;
  publishFixture("micro-app-poll", slug, token());
  await page.goto(`/demo/${slug}/poll`);
  const frame = page.frameLocator("iframe.live");
  await expect(frame.getByRole("heading", { name: "Which direction?" })).toBeVisible();
  await selectInFrame(frame);
  await page.locator(".selbtn").click();
  const compose = page.getByRole("dialog", { name: "New comment" });
  await compose.getByLabel("Comment").fill("Off to the side");
  await compose.getByRole("button", { name: "Post" }).click();
  await expect(compose).toHaveCount(0);

  await chooseMore(page, "View comments");
  const list = page.getByRole("dialog", { name: "Comments" });
  await expect(list.getByText("Off to the side")).toBeVisible();
  await list.evaluate((sheet) => Promise.all(sheet.getAnimations().map((animation) => animation.finished)));
  const width = page.viewportSize()?.width ?? 0;
  const bar = (await page.locator(".viewer-bar").boundingBox()) as Box;
  const panel = (await list.boundingBox()) as Box;
  // Docked to the window's right edge, under the bar, and the page gives it the column: nothing dims it.
  expect(Math.round(panel.x + panel.width)).toBe(width);
  expect(Math.round(panel.y)).toBe(Math.round(bar.y + bar.height));
  const live = (await page.locator("iframe.live").boundingBox()) as Box;
  expect(live.x + live.width).toBeLessThanOrEqual(panel.x + 1);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("side-comments.png") });

  // A thread opens in the same place, and Escape closes it.
  await list.getByText("Off to the side").click();
  const thread = page.getByRole("dialog", { name: /^Comment \d+$/ });
  await expect(thread).toBeVisible();
  await thread.evaluate((sheet) => Promise.all(sheet.getAnimations().map((animation) => animation.finished)));
  expect(Math.round(((await thread.boundingBox()) as Box).x)).toBe(Math.round(panel.x));
  await page.keyboard.press("Escape");
  await expect(thread).toHaveCount(0);
  expect(Math.round(((await page.locator("iframe.live").boundingBox()) as Box).width)).toBe(
    width - Math.round(live.x),
  );
});
