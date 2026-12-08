import assert from "node:assert/strict";
import type { DeliveryState } from "@artifacts/schema";
import { expect, type Page, test } from "@playwright/test";
import { moreItem, openMore, overflowsSideways, token } from "./helpers.ts";
import { publishFixture } from "./seed.ts";

test.use({ serviceWorkers: "block" });

const artifactPath = "/camerabuddy/roadmap/plan";

async function capture(page: Page, name: string) {
  const directory = process.env.E2E_MENU_SHOTS;
  if (directory) await page.screenshot({ path: `${directory}/${name}.png`, animations: "disabled" });
}

test("desktop More is anchored, keyboard navigable and dismissible", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  await page.goto(artifactPath);
  const more = page.getByRole("button", { name: "More", exact: true });
  await expect(more).toHaveAttribute("aria-haspopup", "menu");
  await more.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Camera Buddy roadmap" });
  await expect(menu.getByRole("menuitemradio")).toHaveCount(0);
  await expect(moreItem(menu, "Contents")).toBeFocused();
  const trigger = await more.boundingBox();
  const panel = await menu.boundingBox();
  assert(trigger && panel);
  expect(panel.width).toBeGreaterThanOrEqual(280);
  expect(panel.width).toBeLessThanOrEqual(320);
  expect(panel.y).toBeGreaterThanOrEqual(8);
  expect(panel.x).toBeGreaterThanOrEqual(8);
  expect(trigger.y - (panel.y + panel.height)).toBeCloseTo(6, 0);
  expect(panel.x + panel.width).toBeCloseTo(trigger.x + trigger.width, 0);

  await page.keyboard.press("ArrowDown");
  await expect(moreItem(menu, "Show changes")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(moreItem(menu, "Contents")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(moreItem(menu, "Archive or delete")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(more).toHaveAttribute("aria-expanded", "false");

  await more.click();
  await page.mouse.click(8, 64);
  await expect(menu).toHaveCount(0);

  await more.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowUp");
  await expect(moreItem(menu, "Camera Buddy")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/camerabuddy$/);
  await expect(menu).toHaveCount(0);
});

test("desktop More opens compact dialogs for every artifact action", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  await page.route("**/api/artifacts/*/deliveries", (route) =>
    route.fulfill({
      json: {
        home: {
          environmentId: "review-environment",
          threadId: "review-thread",
          title: "T3 thread",
          setBy: "publish",
          setAt: "2026-01-01T00:00:00Z",
          link: null,
          machine: "Laptop",
          online: true,
        },
        connected: true,
        disabled: false,
        starting: false,
        pending: null,
        held: null,
        asking: null,
        last: {
          status: "sent",
          at: "2026-01-01T00:00:00Z",
          link: "https://app.t3.codes/threads/review-environment/previous-thread",
          title: "Previous review thread",
          machine: "Laptop",
          delivery: "queued",
        },
      } satisfies DeliveryState,
    }),
  );
  await page.route("**/api/artifacts/*/home/candidates", (route) => route.fulfill({ json: [] }));
  await page.goto(artifactPath);
  const menu = page.getByRole("menu", { name: "Camera Buddy roadmap" });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Camera Buddy roadmap");
  await openMore(page);
  await expect(menu.getByText("T3 thread on Laptop")).toBeVisible();
  await expect(moreItem(menu, "Previous review thread")).toHaveAttribute(
    "href",
    "https://app.t3.codes/threads/review-environment/previous-thread",
  );
  const routing = await menu.locator(".delivery-destination").boundingBox();
  const change = await moreItem(menu, "Change").boundingBox();
  assert(routing && change);
  expect(routing.height).toBeLessThanOrEqual(34);
  expect(change.width).toBeLessThan(64);
  await page.emulateMedia({ colorScheme: "light" });
  await capture(page, "desktop-menu-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await capture(page, "desktop-menu-dark");

  for (const [action, title] of [
    ["Share", "Share Camera Buddy roadmap"],
    ["Version history", "Version history"],
    ["Details", "Details"],
    ["Approve or request changes", "Decide on v2"],
    ["Change", "Where comments go"],
    ["Archive or delete", "Camera Buddy roadmap"],
  ] as const) {
    await moreItem(menu, action).click();
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog).not.toContainClass("artifact-sheet");
    await expect(dialog.locator(".grabber")).toHaveCount(0);
    const panel = await dialog.boundingBox();
    const viewport = page.viewportSize();
    assert(panel && viewport);
    expect(panel.width).toBeLessThanOrEqual(500);
    expect(panel.x + panel.width / 2).toBeCloseTo(viewport.width / 2, 0);
    expect(panel.y + panel.height / 2).toBeCloseTo(viewport.height / 2, 0);
    if (action === "Share") {
      await expect(dialog.getByRole("button", { name: "Change general access" })).toBeVisible();
      await capture(page, "desktop-share-dark");
      await page.emulateMedia({ colorScheme: "light" });
      await capture(page, "desktop-share-light");
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(menu).toBeVisible();
  }
});

test("artifact navigation reaches the space and Home and keeps browser history", async ({ page }, info) => {
  const desktop = info.project.name === "desktop";
  await page.goto(artifactPath);
  const nav = page.getByRole("navigation", { name: "Artifact navigation" });
  const home = nav.getByRole("link", { name: "Home", exact: true });
  const space = nav.getByRole("link", { name: "Camera Buddy", exact: true });
  await expect(home).toBeInViewport();
  await expect(space).toBeInViewport();
  await expect(nav.getByRole("link")).toHaveCount(2);
  // Home must never truncate into an ellipsis on any viewport.
  expect(await home.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Camera Buddy roadmap");
  await capture(page, desktop ? "desktop-artifact-back" : "phone-artifact-back");

  await home.click();
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  await page.goBack();
  await expect(space).toBeVisible();

  await space.click();
  await expect(page).toHaveURL(/\/camerabuddy$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/camerabuddy\/roadmap\/plan$/);
  await expect(space).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/\/camerabuddy$/);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Home/ }).click();
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
});

test("desktop C shortcut starts commenting, Escape cancels, and Cmd/Ctrl+Enter posts", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "desktop");
  await page.goto(artifactPath);
  const block = page.locator("[data-block]").first();
  await expect(block).toBeVisible();

  await page.keyboard.press("c");
  await expect(page.getByText("Tap the paragraph your comment is about")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Tap the paragraph your comment is about")).toHaveCount(0);

  await page.keyboard.press("c");
  await block.click();
  const sheet = page.getByRole("dialog", { name: "New comment" });
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  await page.keyboard.press("c");
  await block.click();
  const text = "Shortcut comment test";
  await sheet.getByLabel("Comment").fill(text);
  await page.keyboard.press("Control+Enter");
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Comments" }).getByText(text)).toBeVisible();
});

test("pages show in the content area, switch cleanly, and stay hidden on single-page artifacts", async ({
  page,
}, info) => {
  const desktop = info.project.name === "desktop";
  await page.goto(artifactPath);
  const pagesNav = page.getByRole("navigation", { name: "Pages", exact: true });
  const plan = pagesNav.getByRole("link", { name: /^Plan Changed/ });
  const mocks = pagesNav.getByRole("link", { name: /^Mocks/ });
  await expect(plan).toBeVisible();
  await expect(plan).toHaveAttribute("aria-current", "page");
  await expect(pagesNav.getByText("Research", { exact: true })).toBeVisible();
  await expect(mocks).toBeVisible();
  expect(await overflowsSideways(page)).toBe(false);
  await capture(page, desktop ? "desktop-pages-article-light" : "phone-pages-article-light");

  // Pages are no longer tucked inside the More menu.
  const menu = await openMore(page);
  await expect(moreItem(menu, /^Plan Changed/)).toHaveCount(0);
  await expect(moreItem(menu, /^Mocks/)).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Clicking a page in the content area switches directly to the canvas, where pages remain visible.
  await mocks.click();
  await expect(page).toHaveURL(/\/camerabuddy\/roadmap\/mocks$/);
  await expect(pagesNav.getByRole("link", { name: /^Mocks/ })).toHaveAttribute("aria-current", "page");
  await expect(pagesNav.getByRole("link", { name: /^Plan Changed/ })).toBeVisible();
  await capture(page, desktop ? "desktop-pages-canvas" : "phone-pages-canvas");

  // Switching back works directly from the canvas page bar.
  await pagesNav.getByRole("link", { name: /^Plan Changed/ }).click();
  await expect(page).toHaveURL(/\/camerabuddy\/roadmap\/plan$/);
  await expect(plan).toHaveAttribute("aria-current", "page");

  // A single-page artifact does not render the page bar.
  const singleSlug = `single-${info.project.name}`;
  publishFixture("themed-article", singleSlug, token());
  await page.goto(`/demo/${singleSlug}/doc`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(pagesNav).toHaveCount(0);
});
