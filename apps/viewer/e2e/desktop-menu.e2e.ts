import assert from "node:assert/strict";
import type { DeliveryState } from "@artifacts/schema";
import { expect, type Page, test } from "@playwright/test";
import { moreItem, openMore } from "./helpers.ts";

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
  const pages = menu.getByRole("menuitemradio");
  await expect(pages.first()).toBeFocused();
  await expect(pages.first()).toHaveAttribute("aria-checked", "true");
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
  await expect(pages.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(pages.first()).toBeFocused();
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
  const destination = await pages.nth(1).getAttribute("href");
  assert(destination);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(destination);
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
        pending: null,
        held: null,
        asking: null,
        last: null,
      } satisfies DeliveryState,
    }),
  );
  await page.route("**/api/artifacts/*/home/candidates", (route) => route.fulfill({ json: [] }));
  await page.goto(artifactPath);
  const menu = page.getByRole("menu", { name: "Camera Buddy roadmap" });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Camera Buddy roadmap");
  await openMore(page);
  await expect(menu.getByText("T3 thread on Laptop")).toBeVisible();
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

test("touch keeps the bottom sheet, even at desktop width", async ({ page }, info) => {
  test.skip(info.project.name !== "iphone");
  await page.goto(artifactPath);
  const more = page.getByRole("button", { name: "More", exact: true });
  await expect(more).toHaveAttribute("aria-haspopup", "dialog");
  const sheet = await openMore(page);
  await expect(sheet).toHaveClass(/artifact-sheet/);
  await expect(sheet.locator(".grabber")).toBeVisible();
  const panel = await sheet.boundingBox();
  const viewport = page.viewportSize();
  assert(panel && viewport);
  await expect
    .poll(async () => {
      const bounds = await sheet.boundingBox();
      return bounds ? bounds.y + bounds.height : 0;
    })
    .toBeCloseTo(viewport.height - 10, 0);
  await sheet.getByRole("button", { name: "Close" }).click();
  await page.setViewportSize({ width: 1100, height: 850 });
  await expect(more).toHaveAttribute("aria-haspopup", "dialog");
  await expect(await openMore(page)).toHaveClass(/artifact-sheet/);
});

test("artifact navigation reaches the space and Home and keeps browser history", async ({ page }, info) => {
  const desktop = info.project.name === "desktop";
  await page.goto(artifactPath);
  const nav = page.getByRole("navigation", { name: "Artifact navigation" });
  const back = nav.getByRole("link", { name: "Back to Camera Buddy" });
  await expect(back).toBeInViewport();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Camera Buddy roadmap");
  await capture(page, desktop ? "desktop-artifact-back" : "phone-artifact-back");
  if (desktop) {
    await expect(nav.getByRole("link", { name: "Camera Buddy roadmap" })).toHaveAttribute(
      "href",
      "/camerabuddy/roadmap",
    );
    await nav.getByRole("link", { name: "Home" }).click();
    await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
    await page.goBack();
    await expect(back).toBeVisible();
    await nav.getByRole("link", { name: "Camera Buddy", exact: true }).click();
  } else {
    await expect(nav.getByRole("link")).toHaveCount(1);
    await back.click();
  }
  await expect(page).toHaveURL(/\/camerabuddy$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/camerabuddy\/roadmap\/plan$/);
  await expect(back).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/\/camerabuddy$/);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Home/ }).click();
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
});
