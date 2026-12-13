import { expect, type Locator, type Page, test } from "@playwright/test";
import { moreItem, openMore, token } from "./helpers.ts";
import { publishFixture } from "./seed.ts";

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

test("a free-form page has only the corner button, which follows the theme; a canvas keeps its chrome dark", async ({
  page,
}, info) => {
  const slug = `float-${info.project.name}`;
  publishFixture("micro-app-poll", slug, token());
  const capsule = page.locator(".artifact-nav--float");
  const corner = page.locator("button.corner");

  // A free-form page in Light, even with a dark system: light chrome.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`/demo/${slug}/poll`);
  await pickTheme(page, "Light");
  // The page owns its whole window (08): no breadcrumb sits over it, and the way Home is in More.
  await expect(page.getByRole("navigation", { name: "Artifact navigation" })).toHaveCount(0);
  await expect.poll(() => brightness(corner)).toBeGreaterThan(0.8);
  const menu = await openMore(page);
  await expect(moreItem(menu, "Home")).toHaveAttribute("href", "/");

  // Dark: dark chrome, even with a light system.
  await page.emulateMedia({ colorScheme: "light" });
  await pickTheme(page, "Dark");
  await expect.poll(() => brightness(corner)).toBeLessThan(0.2);

  // Automatic follows the system.
  await pickTheme(page, "Automatic");
  await expect.poll(() => brightness(corner)).toBeGreaterThan(0.8);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => brightness(corner)).toBeLessThan(0.2);

  // A canvas stays dark in Light, and so does what floats on it.
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/camerabuddy/roadmap/mocks");
  await pickTheme(page, "Light");
  await expect(capsule).toBeVisible();
  await expect.poll(() => brightness(capsule)).toBeLessThan(0.2);
  await expect.poll(() => brightness(corner)).toBeLessThan(0.2);
});
