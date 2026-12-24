import { expect, test } from "@playwright/test";
import { signIn, token } from "./helpers.ts";
import { publishPreparedCopy } from "./seed.ts";

test("a version you've opened works with no network", async ({ page, context }) => {
  publishPreparedCopy("offline", token());
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Home");
  await page.goto("/camerabuddy/offline/mocks");
  await page.evaluate(() => navigator.serviceWorker.ready);
  // The first load came before the worker took over, so this one fills its cache.
  await page.reload();
  const picture = page.locator("img").first();
  await expect(picture).toBeVisible();
  await page.waitForLoadState("networkidle");

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator("img").first()).toBeVisible();
  expect(
    await page
      .locator("img")
      .first()
      .evaluate((image: HTMLImageElement) => image.complete),
  ).toBe(true);
  // The worker answered as the server would have, so only the line says these are kept copies.
  await expect(page.locator(".viewer-note")).toHaveText("You're offline. This is v1, as last loaded.");

  // Signing out must not leave that behind for the next person on this device.
  await context.setOffline(false);
  await page.evaluate(() => localStorage.setItem("artifacts.comment.someone.page", "Unsent"));
  await page.goto("/settings");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/sign-in/);
  await expect
    .poll(() => page.evaluate(async () => (await caches.keys()).filter((name) => name !== "shell-v1")))
    .toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("artifacts.comment.someone.page"))).toBeNull();
});
