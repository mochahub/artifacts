import { expect, test } from "@playwright/test";

// Requests the worker makes aren't routed, so it stays out of the way here.
test.use({ serviceWorkers: "block" });

test("an article that doesn't load says so, and Try again loads it", async ({ page }) => {
  let failing = true;
  await page.route("**/v/*/article/*", (route) =>
    failing ? route.fulfill({ status: 503, body: "" }) : route.continue(),
  );
  await page.goto("/camerabuddy/roadmap/plan");
  await expect(page.getByText("Couldn't load this.")).toBeVisible();
  failing = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator('[data-block="phase-1"]')).toHaveText("Phase 1");
  await expect(page.getByText("Couldn't load this.")).toHaveCount(0);
});

test("a view whose code doesn't arrive says so, and the bar still leads away", async ({ page }) => {
  await page.route("**/assets/view-*.js", (route) => route.abort());
  await page.goto("/camerabuddy/roadmap/plan");
  await expect(page.getByText("Couldn't load this.")).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Artifact navigation" });
  await nav.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
});

test("a reload while a page's code is on its way isn't held up", async ({ page }) => {
  // The first answer never comes, so the reload is what ends that request.
  let first = true;
  await page.route("**/assets/view-*.js", (route) => {
    if (!first) return route.continue();
    first = false;
  });
  const asked = page.waitForRequest("**/assets/view-*.js");
  await page.goto("/camerabuddy/roadmap/plan", { waitUntil: "commit" });
  await asked;
  await page.reload();
  await expect(page.locator('[data-block="phase-1"]')).toHaveText("Phase 1");
});
