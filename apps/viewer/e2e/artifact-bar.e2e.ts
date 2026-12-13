import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { box, moreItem, openMore, overflowsSideways, token } from "./helpers.ts";
import { publishCopy, publishFixture } from "./seed.ts";

// The bar around every page of an artifact (06): always there, never over the page, with the sidebar
// beside it or, on a phone, in a drawer.

test.describe.configure({ timeout: 120_000 });

/** Relative luminance-ish brightness of a computed background, 0 (black) to 1 (white). */
const brightness = (target: Locator) =>
  target.evaluate((node) => {
    const value = getComputedStyle(node).backgroundColor;
    const numbers = (value.match(/[\d.]+/g) ?? []).map(Number);
    const scale = value.startsWith("color(") ? 1 : 255;
    const [r = 0, g = 0, b = 0] = numbers;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / scale;
  });

async function pickTheme(page: Page, name: "Light" | "Dark" | "Automatic") {
  await page.evaluate(
    (value) => localStorage.setItem("artifacts.theme", value),
    name === "Automatic" ? "auto" : name.toLowerCase(),
  );
  await page.reload();
}

const trail = (page: Page) => page.getByRole("navigation", { name: "Artifact navigation" });
const rail = (page: Page) => page.locator("aside.rail");

test("the bar follows the theme on every kind of page, above a canvas that stays dark", async ({
  page,
}, info) => {
  const slug = `float-${info.project.name}${info.repeatEachIndex}`;
  publishFixture("micro-app-poll", slug, token());
  const bar = page.locator(".viewer-bar");

  // A free-form page in Light, even with a dark system: a light bar.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`/demo/${slug}/poll`);
  await pickTheme(page, "Light");
  await expect(trail(page)).toBeVisible();
  await expect.poll(() => brightness(bar)).toBeGreaterThan(0.8);

  // Dark: a dark bar, even with a light system.
  await page.emulateMedia({ colorScheme: "light" });
  await pickTheme(page, "Dark");
  await expect.poll(() => brightness(bar)).toBeLessThan(0.2);

  // Automatic follows the system.
  await pickTheme(page, "Automatic");
  await expect.poll(() => brightness(bar)).toBeGreaterThan(0.8);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => brightness(bar)).toBeLessThan(0.2);

  // A canvas stays dark in Light; the bar above it is the viewer's, so it doesn't.
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/camerabuddy/roadmap/mocks");
  await pickTheme(page, "Light");
  await expect(trail(page)).toBeVisible();
  await expect.poll(() => brightness(bar)).toBeGreaterThan(0.8);
  await expect.poll(() => brightness(page.locator(".cv"))).toBeLessThan(0.2);
});

test("a page fills what the bar and the sidebar leave, and the way up is in the bar", async ({
  page,
}, info) => {
  const desktop = info.project.name === "desktop";
  const slug = `fills-${info.project.name}`;
  publishFixture("micro-app-poll", slug, token());
  // A canvas with no comments: with some, their panel takes the right of it on a desktop.
  publishCopy(slug, token());
  const viewport = page.viewportSize();
  assert(viewport);
  for (const [path, area] of [
    [`/demo/${slug}/poll`, "iframe.live"],
    [`/camerabuddy/${slug}/mocks`, ".cv"],
  ] as const) {
    await page.goto(path);
    await expect(page.locator(area)).toBeVisible();
    const left = desktop ? (await box(page, "aside.rail")).right : 0;
    const bar = await box(page, ".viewer-bar");
    expect(bar).toMatchObject({ x: left, y: 0, h: 44, right: viewport.width });
    expect(await box(page, area)).toMatchObject({
      x: left,
      y: bar.bottom,
      right: viewport.width,
      bottom: viewport.height,
    });
    expect(await overflowsSideways(page)).toBe(false);
    await expect(trail(page).getByRole("link")).toHaveCount(2);
    await expect(trail(page).getByRole("link", { name: "Home", exact: true })).toBeInViewport({ ratio: 1 });
  }

  await page.goto(`/demo/${slug}/poll`);
  await trail(page).getByRole("link", { name: "demo", exact: true }).click();
  await expect(page).toHaveURL(/\/demo$/);
  await page.goBack();
  await expect(
    page.frameLocator("iframe.live").getByRole("heading", { name: "Which direction?" }),
  ).toBeVisible();
  await trail(page).getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
});

test("the title gives way first: it shortens, then goes, and the links stay whole", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "iphone");
  await page.goto("/camerabuddy/roadmap/plan");
  const home = trail(page).getByRole("link", { name: "Home", exact: true });
  const space = trail(page).getByRole("link", { name: "Camera Buddy", exact: true });
  const title = trail(page).getByText("Camera Buddy roadmap", { exact: true });
  for (const width of [430, 393, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const link of [home, space]) {
      await expect(link).toBeInViewport({ ratio: 1 });
      expect(await link.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    expect(await overflowsSideways(page)).toBe(false);
  }
  // No room for even a few letters of it here, so it is gone rather than a stub.
  await expect(title).not.toBeInViewport();
});

test("on a desktop the bar's button hides the sidebar, the same one Home has", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  await page.goto("/camerabuddy/roadmap/plan");
  await expect(rail(page)).toBeVisible();
  // One button for it, not the rail's own as well.
  const hide = page.getByRole("button", { name: "Hide sidebar" });
  await expect(hide).toHaveCount(1);
  await expect(hide).toHaveAttribute("aria-expanded", "true");
  // By keyboard: the button stays where it is and keeps the focus. (Safari never focuses one on a click.)
  await hide.focus();
  await page.keyboard.press("Enter");
  await expect(rail(page)).toBeHidden();
  const show = page.getByRole("button", { name: "Show sidebar" });
  await expect(show).toHaveCount(1);
  await expect(show).toBeFocused();
  expect((await box(page, ".viewer-bar")).x).toBe(0);

  await trail(page).getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  await expect(rail(page)).toBeHidden();
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await expect(rail(page)).toBeVisible();
  await page.goBack();
  await expect(trail(page)).toBeVisible();
  await expect(rail(page)).toBeVisible();
});

test("on a phone the sidebar is a drawer, closed until asked for", async ({ page }, info) => {
  test.skip(info.project.name !== "iphone");
  await page.goto("/camerabuddy/roadmap/plan");
  const show = page.getByRole("button", { name: "Show sidebar" });
  const drawer = page.getByRole("dialog", { name: "Sidebar" });
  await expect(show).toBeVisible();
  await expect(drawer).toHaveCount(0);
  await expect(page.locator("nav.tabbar")).toHaveCount(0);

  const open = async () => {
    await show.click();
    await expect(drawer.getByRole("link", { name: "Inbox", exact: true })).toBeVisible();
    await expect.poll(() => drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    // At rest: it slides in.
    await expect.poll(async () => (await drawer.boundingBox())?.x).toBe(0);
  };
  await open();
  const panel = await drawer.boundingBox();
  const viewport = page.viewportSize();
  assert(panel && viewport);
  expect(panel.width).toBeLessThanOrEqual(Math.min(viewport.width * 0.86, 320) + 1);
  expect(panel.height).toBe(viewport.height);

  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(show).toBeFocused();

  await open();
  await page.mouse.click(viewport.width - 10, viewport.height / 2);
  await expect(drawer).toHaveCount(0);
  await expect(show).toBeFocused();

  await open();
  await drawer.getByRole("button", { name: "Hide sidebar" }).click();
  await expect(drawer).toHaveCount(0);

  // Never remembered: the next page starts without it, and so does this one again.
  await open();
  await page.reload();
  await expect(show).toBeVisible();
  await expect(drawer).toHaveCount(0);

  await open();
  await drawer.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  await expect(drawer).toHaveCount(0);
});

test("More lists the pages only when one of them can't hold links of its own", async ({ page }, info) => {
  const slug = `pageless-${info.project.name}`;
  publishFixture("linked-pages", slug, token(), (dir) => {
    const file = join(dir, "artifact.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    manifest.pages = manifest.pages.filter((entry: { kind: string }) => entry.kind === "prototype");
    writeFileSync(file, JSON.stringify(manifest));
    // The page that went is no longer there to link to.
    const index = join(dir, "index.html");
    writeFileSync(index, readFileSync(index, "utf8").replace('<a href="notes">Notes</a>', ""));
  });
  await page.goto(`/demo/${slug}/film`);
  await expect(page.frameLocator("iframe.live").getByRole("heading", { level: 1 })).toBeVisible();
  const menu = await openMore(page);
  await expect(moreItem(menu, "Details")).toBeVisible();
  await expect(menu.getByText("How it was made")).toHaveCount(0);
  await expect(menu.getByText("Film", { exact: true })).toHaveCount(0);
  // The space is here too; Home is the bar's.
  await expect(moreItem(menu, "demo")).toHaveAttribute("href", "/demo");
  await expect(moreItem(menu, "Home")).toHaveCount(0);

  await page.goto("/camerabuddy/roadmap/mocks");
  await expect(page.locator(".cv")).toBeVisible();
  await expect((await openMore(page)).getByText("Exposure metering")).toBeVisible();
});

test("a comment's pin lands where it was put, with the sidebar open and then hidden", async ({
  page,
}, info) => {
  const slug = `offset-${info.project.name}${info.repeatEachIndex}`;
  publishFixture("micro-app-poll", slug, token());
  await page.goto(`/demo/${slug}/poll`);
  const heading = page.frameLocator("iframe.live").getByRole("heading", { name: "Which direction?" });
  await expect(heading).toBeVisible();
  const desktop = info.project.name === "desktop";
  if (desktop) await expect(rail(page)).toBeVisible();
  // In the window's coordinates, as the frame's own box is counted in by both.
  const middle = async (target: Locator) => {
    const at = await target.boundingBox();
    assert(at);
    return { x: at.x + at.width / 2, y: at.y + at.height / 2 };
  };
  const pin = page.getByRole("button", { name: /^Comment \d+$/ });
  const onSpot = async () => {
    const [spot, mark] = [await middle(heading), await middle(pin)];
    return Math.hypot(spot.x - mark.x, spot.y - mark.y);
  };

  await moreItem(await openMore(page), "Comment").click();
  await expect(page.getByText("Tap where your comment goes")).toBeVisible();
  const spot = await middle(heading);
  await page.mouse.click(spot.x, spot.y);
  const sheet = page.getByRole("dialog", { name: "New comment" });
  await sheet.getByLabel("Comment").fill("Right here");
  await sheet.getByRole("button", { name: "Post" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(pin).toBeVisible();
  await expect.poll(onSpot).toBeLessThan(2);

  if (!desktop) return;
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  await expect(rail(page)).toBeHidden();
  await expect.poll(onSpot).toBeLessThan(2);
});
