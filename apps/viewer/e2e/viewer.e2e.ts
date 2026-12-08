import { expect, type Page, test } from "@playwright/test";
import {
  box,
  chooseMore,
  here,
  moreItem,
  moreSurface,
  openMore,
  overflowsSideways,
  pointer,
  settle,
  shot,
  tap,
  transform,
  watchErrors,
} from "./helpers.ts";

const desktop = { desktop: true };
/** The fixture's artifact as a tile in a space. */
const roadmapTile = (page: Page) =>
  page.getByRole("main").getByRole("link", { name: /Camera Buddy roadmap/ });

test("home, Library and a space list the fixture", async ({ page }) => {
  const errors = watchErrors(page);
  // Reading the fixture puts it in the recent list even if other publishes lead the front page.
  const seen = page.waitForResponse((response) => response.url().endsWith("/seen") && response.ok());
  await page.goto("/camerabuddy/roadmap/plan");
  await seen;
  await page.goto("/");
  const home = page.getByRole("main");
  await expect(home.getByRole("heading", { name: "Needs you" })).toBeVisible();
  await expect(home.locator("#home-front-title")).toBeVisible();
  const frontPage = home.locator(".home-stories");
  const roadmap = frontPage.getByRole("link", { name: /Camera Buddy roadmap/ }).filter({ visible: true });
  if (!(await roadmap.count())) {
    await frontPage.getByRole("link", { name: /See all \d+ recent items/ }).click();
    await expect(home.getByRole("heading", { name: "Recent items" })).toBeVisible();
    if (!(await roadmapTile(page).count())) {
      await home.getByRole("link", { name: "Next", exact: true }).click();
    }
    await expect(roadmapTile(page)).toBeVisible();
  } else {
    await expect(roadmap).toBeVisible();
  }

  await page.goto("/projects");
  const library = page.getByRole("main");
  await expect(library.getByRole("heading", { level: 1 })).toHaveText("Library");
  const space = library
    .getByRole("link", { name: /Camera Buddy/ })
    .and(page.locator('[href="/camerabuddy"]'));
  await expect(space).toBeVisible();
  await shot(page, "01-2-projects", desktop);

  await space.click();
  await expect(page).toHaveURL(/\/camerabuddy$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Camera Buddy");
  await expect(roadmapTile(page)).toBeVisible();
  // Every filter and the sort control fit on a phone, with nothing past the edge.
  expect(await overflowsSideways(page)).toBe(false);
  const width = (page.viewportSize() as { width: number }).width;
  for (const name of ["All", "Your turn", "Approved", "Archived"]) {
    const button = page
      .getByRole("group", { name: "Filter by status" })
      .getByRole("button", { name, exact: true });
    const b = await button.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { right: r.right, clipped: el.scrollWidth > el.clientWidth };
    });
    expect(b.right).toBeLessThanOrEqual(width);
    expect(b.clipped).toBe(false);
  }
  expect((await box(page, ".sort")).right).toBeLessThanOrEqual(width);

  // Retyping never empties the grid: the last list stays until the next answer lands. The one
  // delayed handler removes itself; unrouting a sleeping handler makes its continue() throw.
  await page.route(
    "**/artifacts?*",
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.continue();
    },
    { times: 1 },
  );
  const asked = page.waitForRequest("**/artifacts?*");
  await page.getByLabel("Find in this space").fill("ro");
  await asked;
  await expect(roadmapTile(page)).toBeVisible();
  await expect(page.getByText("Nothing here.")).toHaveCount(0);

  await page.getByRole("button", { name: "Approved" }).click();
  await expect(page.getByText("Nothing here.")).toBeVisible();
  await page
    .getByRole("group", { name: "Filter by status" })
    .getByRole("button", { name: "All", exact: true })
    .click();
  await page.getByLabel("Find in this space").fill("nope");
  await expect(page.getByText("Nothing here.")).toBeVisible();
  await page.getByLabel("Find in this space").fill("road");
  await expect(roadmapTile(page)).toBeVisible();
  await shot(page, "01-3-project", desktop);
  expect(errors).toEqual([]);
});

test("the artifact shows what changed, with the page switcher and version history", {
  tag: "@smoke",
}, async ({ page }) => {
  const errors = watchErrors(page);
  // A cold load shows the page's shape, never a blank screen, until the artifact arrives.
  await page.route(
    "**/api/artifacts/by-slug/**",
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      await route.continue();
    },
    { times: 1 },
  );
  await page.goto("/camerabuddy/roadmap?from=home#intro");
  await expect(page.locator(".ph-line").first()).toBeVisible();
  await expect(page).toHaveURL(/\/camerabuddy\/roadmap\/plan\?from=home#intro$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Camera Buddy roadmap");
  await expect(page.getByRole("button", { name: "More", exact: true })).toHaveCount(1);
  await expect(page).toHaveTitle("Plan – Camera Buddy roadmap – Mochahub");

  const pagesNav = page.getByRole("navigation", { name: "Pages", exact: true });
  const plan = pagesNav.getByRole("link", { name: "Plan Changed", exact: true });
  await expect(plan).toBeVisible();
  await expect(plan).toHaveAttribute("aria-current", "page");
  await expect(pagesNav.getByText("Research", { exact: true })).toBeVisible();
  await expect(pagesNav.getByRole("link", { name: /Mocks/ })).toBeVisible();

  const menu = await openMore(page);
  await expect(moreItem(menu, "Camera Buddy")).toHaveAttribute("href", "/camerabuddy");
  await expect(moreItem(menu, "Plan Changed")).toHaveCount(0);
  await expect(moreItem(menu, /Mocks/)).toHaveCount(0);
  await expect(moreItem(menu, "Approve or request changes")).toBeVisible();
  await shot(page, "01-5-switcher", desktop);
  await moreItem(menu, "Version history").click();
  await expect(page.getByRole("dialog", { name: "Version history" }).getByText("v1")).toBeVisible();
  await shot(page, "01-6-versions", desktop);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(moreSurface(page)).toHaveCount(0);

  await pagesNav.getByRole("link", { name: /Mocks/ }).click();
  await expect(page).toHaveURL(/\/roadmap\/mocks$/);
  await expect(pagesNav.getByRole("link", { name: /Mocks/ })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("img")).toHaveCount(26);
  await expect
    .poll(() =>
      page
        .getByRole("img")
        .evaluateAll((images) =>
          images.every(
            (image) => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0,
          ),
        ),
    )
    .toBe(true);
  expect(errors).toEqual([]);
});

test("the canvas: every frame drawn, changed marked, fit, frames list and deep links", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/camerabuddy/roadmap/mocks");
  await expect(page.getByRole("img")).toHaveCount(26);
  // Marked on the canvas, where only its outline says so.
  await expect(page.locator(".fr.chg")).toHaveCount(1);
  await expect(page.getByText("Onboarding").first()).toBeVisible();
  await settle(page);
  await shot(page, "02-1-overview", desktop);

  await chooseMore(page, /^Frames/);
  await page.getByRole("button", { name: /Changed 1/ }).click();
  await shot(page, "02-5-frames", desktop);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Live view/ })
    .click();
  await expect(page).toHaveURL(/#frame=live-view$/);
  await expect(here(page, "Live view")).toBeVisible();
  await settle(page);
  await shot(page, "02-2-one-frame", desktop);
  const frame = await box(page, '.fr[data-frame="live-view"]');
  const title = await box(page, ".brd:nth-child(2)");
  expect(frame.right).toBeLessThanOrEqual((await box(page, ".cv")).right + 1);
  expect(title.y).toBeGreaterThanOrEqual((await box(page, ".frame-caption")).bottom);

  // The picture got sharper after decode, without ever going blank.
  await expect(page.locator('.fr[data-frame="live-view"] img')).not.toHaveAttribute(
    "src",
    (await page.locator('.fr[data-frame="welcome"] img').getAttribute("src")) as string,
  );

  await page.goto("/camerabuddy/roadmap/mocks#frame=timer");
  await expect(here(page, "Timer")).toBeVisible();
  expect(errors).toEqual([]);
});

test("canvas gestures: pan and pinch with touch", async ({ page, browserName }, info) => {
  test.skip(info.project.name !== "iphone", "touch only");
  expect(browserName).toBe("webkit");
  await page.goto("/camerabuddy/roadmap/mocks");
  await expect(page.getByRole("img")).toHaveCount(26);
  await settle(page);
  const before = await transform(page);
  const fire = (type: string, id: number, x: number, y: number) =>
    pointer(page, type, x, y, { id, touch: true });

  await fire("pointerdown", 1, 100, 300);
  await fire("pointermove", 1, 140, 340);
  await fire("pointermove", 1, 180, 380);
  await fire("pointerup", 1, 180, 380);
  const panned = await transform(page);
  expect(panned.x).toBeGreaterThan(before.x + 50);
  expect(panned.y).toBeGreaterThan(before.y + 50);
  expect(panned.s).toBe(before.s);

  await fire("pointerdown", 1, 150, 300);
  await fire("pointerdown", 2, 250, 300);
  await fire("pointermove", 1, 100, 300);
  await fire("pointermove", 2, 300, 300);
  await fire("pointerup", 1, 100, 300);
  await fire("pointerup", 2, 300, 300);
  expect((await transform(page)).s).toBeGreaterThan(panned.s * 1.5);
});

test("canvas: double-tap fits a frame and back; the keyboard works", async ({ page }, info) => {
  await page.goto("/camerabuddy/roadmap/mocks#frame=timer");
  await expect(here(page, "Timer")).toBeVisible();
  await settle(page);
  const screen = page.viewportSize() as { width: number; height: number };
  await tap(page, screen.width / 2, screen.height / 2);
  // Two taps a moment apart, as a finger makes them.
  await page.waitForTimeout(60);
  await tap(page, screen.width / 2, screen.height / 2);
  await expect(page.locator(".frame-caption")).toHaveCount(0);
  if (info.project.name === "desktop") {
    await page.keyboard.press("n");
    await expect(here(page, "Welcome")).toBeVisible();
    await page.keyboard.press("0");
    await page.keyboard.press("1");
    await expect.poll(async () => (await transform(page)).s).toBeCloseTo(1, 5);
  }
});

test("the article: blocks, embeds, changed sections, settings and contents", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/camerabuddy/roadmap/plan");
  await expect(page.getByRole("heading", { name: "Camera Buddy roadmap" })).toBeVisible();
  await expect(page.locator('[data-block="phase-1"]')).toHaveText("Phase 1");
  await expect(page.locator('[data-block="phase-0/p2"]')).toBeVisible();
  await expect(page.locator('[data-verdict="verified"]')).toBeVisible();
  await expect(page.locator(".article svg").first()).toBeVisible();
  // Visible: a picture v2 replaced is kept, hidden, until Changes is on.
  const figure = page.locator(".article figure img").filter({ visible: true }).first();
  await expect(figure).toHaveJSProperty("complete", true);
  await figure.evaluate((img: HTMLImageElement) => img.decode());
  expect(await figure.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  // The fixture's v2 rewords a sentence and swaps a board picture, which an embedded frame may show.
  await expect(page.getByText(/^Changed in \d+ places? since v1\.$/)).toBeVisible();
  await expect(page).toHaveTitle("Plan – Camera Buddy roadmap – Mochahub");
  await shot(page, "03-1-reading", desktop);
  // The words v2 added, marked where they are; hidden until Changes is on.
  await expect(page.locator(".article ins.chg")).toHaveText("a faster");
  await chooseMore(page, "Show changes");
  await expect(page.locator(".show-changes ins.chg", { hasText: "a faster" })).toBeInViewport();

  expect(await overflowsSideways(page)).toBe(false);

  await chooseMore(page, "Reading settings");
  await page.getByRole("button", { name: "Large" }).click();
  await page.getByRole("button", { name: "Sans" }).click();
  await expect(page.locator(".article")).toHaveAttribute("style", /--ui/);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("artifacts.read.font"))).toBe("sans");

  // Dark is the user's choice across the site, whatever the system is (these browsers run light).
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const light = await background();
  await page.getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(background).not.toBe(light);
  await page.getByRole("button", { name: "Light" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect.poll(background).toBe(light);
  await page.getByRole("button", { name: "Dark" }).click();
  await page.getByRole("button", { name: "Automatic" }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./);
  await page.reload();
  await expect(page.locator(".article")).toHaveAttribute("style", /21px/);
  await expect(page.locator(".article")).toHaveAttribute("style", /--ui/);
  await shot(page, "03-6-settings", desktop);

  // Images above the target change the layout as they load, so settle first.
  await page
    .locator(".article figure img")
    .first()
    .evaluate((img: HTMLImageElement) => img.decode());
  await chooseMore(page, "Contents");
  // Focus moves into the dialog as soon as it opens.
  const contents = page.getByRole("dialog", { name: "Contents" });
  await expect
    .poll(() => contents.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
  await contents.getByRole("button", { name: "Phase 2" }).click();
  await expect(page.locator('[data-block="phase-2"]')).toBeInViewport();
  expect(errors).toEqual([]);
});

test("the reader's corner stays in reach while scrolling", async ({ page }) => {
  await page.goto("/camerabuddy/roadmap/plan");
  const corner = page.getByRole("button", { name: "More", exact: true });
  await expect(corner).toBeInViewport();
  const before = await box(page, ".corner");
  await page.locator('[data-block="phase-2"]').scrollIntoViewIfNeeded();
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  await expect(corner).toBeInViewport();
  expect(await box(page, ".corner")).toEqual(before);
  await expect(moreItem(await openMore(page), "Contents")).toBeVisible();
});

test("a pinned version shows that version", async ({ page }) => {
  await page.goto("/camerabuddy/roadmap/v/1/plan");
  await expect((await openMore(page)).locator(".vchip, .desktop-menu-version")).toHaveText("v1");
  await expect(page.getByText("Ship pairing, live view")).toBeVisible();
  await page.goto("/camerabuddy/roadmap/plan?v=1");
  await expect((await openMore(page)).locator(".vchip, .desktop-menu-version")).toHaveText("v1");
  await page.goto("/camerabuddy/roadmap/v/9/plan");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Nothing here");
});

test("signed-out visitors are sent to sign in and back", async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/camerabuddy/roadmap/plan");
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await context.close();
});

test("site theme switcher applies Light, Dark and Automatic across every screen", async ({ page }, info) => {
  const desktop = info.project.name === "desktop";
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(desktop ? "/" : "/settings");
  const switcher = page.getByRole("group", { name: "Theme" });
  await expect(switcher).toBeVisible();
  expect(await overflowsSideways(page)).toBe(false);

  const light = await background();
  await switcher.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(background).not.toBe(light);
  const dark = await background();

  // Persists across reload and across navigation between articles and Home.
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(background).toBe(dark);

  await page.goto("/camerabuddy/roadmap/plan");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(background).toBe(dark);
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(background).toBe(dark);

  // Light overrides a dark OS preference.
  await page.emulateMedia({ colorScheme: "dark" });
  if (!desktop) await page.goto("/settings");
  await switcher.getByRole("button", { name: "Light", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect.poll(background).toBe(light);

  // Automatic follows the OS preference dynamically.
  await switcher.getByRole("button", { name: "Automatic", exact: true }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./);
  await expect.poll(background).toBe(dark);
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(background).toBe(light);
});
