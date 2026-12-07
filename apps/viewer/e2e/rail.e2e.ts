import assert from "node:assert/strict";
import { expect, type Page, test } from "@playwright/test";

test.use({ serviceWorkers: "block", colorScheme: "light" });

const width = async (page: Page) => (await page.locator("aside.rail").boundingBox())?.width ?? 0;

async function capture(page: Page, name: string) {
  const directory = process.env.E2E_RAIL_SHOTS;
  if (directory) await page.screenshot({ path: `${directory}/${name}.png`, animations: "disabled" });
}

/** Drags the rail's edge sideways by `by` pixels with the mouse. */
async function drag(page: Page, by: number) {
  const edge = await page.getByRole("separator", { name: "Resize sidebar" }).boundingBox();
  assert(edge);
  const x = edge.x + edge.width / 2;
  const y = edge.y + edge.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by / 2, y, { steps: 4 });
  await page.mouse.move(x + by, y, { steps: 4 });
  await page.mouse.up();
}

test("the desktop rail starts wider, resizes by dragging or keys, and remembers it", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "desktop");
  await page.goto("/");
  const rail = page.locator("aside.rail");
  const grip = page.getByRole("separator", { name: "Resize sidebar" });
  await expect(rail).toBeVisible();
  expect(await width(page)).toBeCloseTo(300, 0);
  await expect(grip).toHaveAttribute("aria-valuenow", "300");
  await capture(page, "1-default");

  // Dragging far past the minimum stops there, and the theme switcher still fits.
  await drag(page, -150);
  await expect.poll(() => width(page)).toBeCloseTo(216, 0);
  await expect(grip).toHaveAttribute("aria-valuenow", "216");
  const switcher = page.locator(".rail-foot .theme-seg");
  expect(await switcher.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await capture(page, "2-narrowest");

  await drag(page, 144);
  await expect.poll(() => width(page)).toBeCloseTo(360, 0);
  await page.reload();
  await expect(rail).toBeVisible();
  expect(await width(page)).toBeCloseTo(360, 0);

  await grip.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(grip).toHaveAttribute("aria-valuenow", "344");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(grip).toHaveAttribute("aria-valuenow", "392");
  await page.keyboard.press("End");
  await expect.poll(() => width(page)).toBeCloseTo(440, 0);
  await capture(page, "3-widest");
  await grip.dblclick();
  await expect.poll(() => width(page)).toBeCloseTo(300, 0);
});

test("the desktop rail hides behind a button and comes back the same width", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  // Narrow enough that Home's column reaches the window's left edge, where the button sits.
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto("/");
  const rail = page.locator("aside.rail");
  await expect(rail).toBeVisible();
  await drag(page, -40);
  await expect.poll(() => width(page)).toBeCloseTo(260, 0);

  await page.getByRole("button", { name: "Hide sidebar" }).click();
  await expect(rail).toBeHidden();
  const show = page.getByRole("button", { name: "Show sidebar" });
  await expect(show).toBeFocused();
  await expect(show).toHaveAttribute("aria-expanded", "false");
  // The page's content starts clear of the button.
  const button = await show.boundingBox();
  assert(button);
  for (const path of ["/", "/activity", "/projects", "/search"]) {
    if (path !== "/") await page.goto(path);
    const contentLeft = await page
      .locator("main.main")
      .evaluate(
        (main) => main.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(main).paddingLeft),
      );
    expect(contentLeft, path).toBeGreaterThanOrEqual(button.x + button.width + 8);
  }
  await page.goto("/");
  await expect(show).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await capture(page, "4-hidden");

  await page.reload();
  await expect(rail).toBeHidden();
  await show.click();
  await expect(rail).toBeVisible();
  expect(await width(page)).toBeCloseTo(260, 0);
  await expect(page.getByRole("button", { name: "Hide sidebar" })).toBeFocused();
});

test("a phone keeps its tab bar even when the rail was hidden on desktop", async ({ page }, info) => {
  test.skip(info.project.name !== "iphone");
  await page.addInitScript(() => localStorage.setItem("artifacts.rail.collapsed", "true"));
  await page.goto("/");
  await expect(page.locator("nav.tabbar")).toBeVisible();
  await expect(page.getByRole("button", { name: "Show sidebar" })).toBeHidden();
  await expect(page.locator("aside.rail")).toBeHidden();
});
