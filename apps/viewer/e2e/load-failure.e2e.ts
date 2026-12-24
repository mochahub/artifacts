import { expect, type Route, test } from "@playwright/test";
import { auth, stranger, token } from "./helpers.ts";
import { publishFixture, publishPreparedCopy } from "./seed.ts";
import { BASE_URL } from "./stack.ts";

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

/** Answers 503 until `end` is called, as a server that is restarting does. */
function outage() {
  let down = true;
  return {
    handle: (route: Route) => (down ? route.fulfill({ status: 503, body: "" }) : route.continue()),
    end() {
      down = false;
    },
  };
}

test("a free-form page that doesn't load says so in readable words, and Try again opens it", async ({
  page,
}, info) => {
  const slug = `lost-frame-${info.project.name}`;
  publishFixture("micro-app-poll", slug, token());
  const server = outage();
  await page.route("**/content-token", server.handle);
  await page.goto(`/demo/${slug}/poll`);
  await expect(page.getByText("Couldn't load this.")).toBeVisible();
  // On the viewer's own background, not the canvas's: the words are the theme's.
  const [area, viewer] = await page.evaluate(() =>
    [".live-failed", "body"].map(
      (part) => getComputedStyle(document.querySelector(part) as Element).backgroundColor,
    ),
  );
  expect(area).toBe(viewer);
  server.end();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.frameLocator("iframe.live").getByRole("heading", { name: "Which direction?" }),
  ).toBeVisible();
});

test("a link to a page whose code doesn't arrive says so, with Home still there", async ({ page }) => {
  await page.route("**/assets/project-*.js", (route) => route.abort());
  await page.goto("/projects");
  await page.getByRole("main").locator('a[href="/camerabuddy"]').click();
  await expect(page).toHaveURL(/\/camerabuddy$/);
  await expect(page.getByText("Couldn't load this.")).toBeVisible();
  await page.unroute("**/assets/project-*.js");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Camera Buddy" })).toBeVisible();
});

test("search and a settings page whose code doesn't arrive say so and can be left", async ({ page }) => {
  await page.route(/\/assets\/(search-box|domains)-.*\.js/, (route) => route.abort());
  await page.goto("/settings/domains");
  await expect(page.getByText("Couldn't load this.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("dialog", { name: "Search" });
  await expect(search.getByText("Couldn't load this.")).toBeVisible();
  await search.getByRole("button", { name: "Close" }).click();
  await expect(search).toHaveCount(0);
});

test("a link that couldn't be checked isn't called dead, and one that is still is", async ({
  page,
  browser,
}, info) => {
  const slug = `shared-${info.project.name}`;
  publishPreparedCopy(slug, token());
  const found = await page.request.get(`/api/artifacts/by-slug/camerabuddy/${slug}`, { headers: auth() });
  const { id } = (await found.json()) as { id: string };
  const made = await page.request.put(`/api/artifacts/${id}/link`, {
    headers: { ...auth(), Origin: BASE_URL },
    data: { permission: "view" },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const { url } = ((await made.json()) as { link: { url: string } }).link;

  const context = await stranger(browser);
  const guest = await context.newPage();
  const server = outage();
  await guest.route(/\/api\/(s\/[^/]+\/guest|invites\/|reset\/)/, server.handle);
  await guest.goto(url);
  await expect(guest.getByText("Couldn't load this.")).toBeVisible();
  for (const path of ["/join/not-a-real-invite", "/reset/not-a-real-reset"]) {
    const other = await context.newPage();
    await other.route(/\/api\/(invites|reset)\//, server.handle);
    await other.goto(path);
    await expect(other.getByText("Couldn't load this.")).toBeVisible();
    await expect(other.getByText("no longer works")).toHaveCount(0);
  }
  server.end();
  await guest.getByRole("button", { name: "Try again" }).click();
  await expect(guest).toHaveURL(new RegExp(`/camerabuddy/${slug}/`));

  for (const path of ["/s/not-a-real-link", "/join/not-a-real-invite", "/reset/not-a-real-reset"]) {
    await guest.unrouteAll();
    await guest.goto(path);
    await expect(guest.getByRole("heading", { name: /no longer works$/ })).toBeVisible();
  }
  await context.close();
});

test("a comparison that doesn't load says so, and names each side once it has", async ({ page }, info) => {
  const slug = `cmp-lost-${info.project.name}`;
  publishPreparedCopy(slug, token(), true);
  const server = outage();
  await page.route("**/compare?from=*", (route) =>
    route.request().resourceType() === "document" ? route.continue() : server.handle(route),
  );
  await page.goto(`/camerabuddy/${slug}/compare?from=1&to=2`);
  await expect(page.getByText("Couldn't load this.")).toBeVisible();
  const trail = page.getByRole("navigation", { name: "Artifact navigation" });
  await expect(trail.getByRole("link", { name: "Home", exact: true })).toBeVisible();
  server.end();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("v1 and v2");
  await expect(page).toHaveTitle(/^v1 and v2 – /);
  await expect(page.locator(".diff .sides").first()).toHaveText("v1v2");
  await expect(page.getByText("mocks/")).toHaveCount(0);
});

test("a canvas whose pictures don't come says so on each frame, and one press asks for them all", async ({
  page,
}, info) => {
  // A copy of its own: other tests leave comments on the shared one, and a pin can cover the button.
  const slug = `lost-pictures-${info.project.name}`;
  publishPreparedCopy(slug, token());
  await page.route("**/api/artifacts/*/r/*", (route) => route.abort());
  await page.goto(`/camerabuddy/${slug}/mocks`);
  const lost = page.getByRole("button", { name: "Couldn't load this. Try again" });
  await expect(lost).toHaveCount(26);
  await page.unroute("**/api/artifacts/*/r/*");
  await lost.first().click();
  await expect(lost).toHaveCount(0);
  await expect
    .poll(() =>
      page
        .locator(".fr img")
        .evaluateAll((all) => (all as HTMLImageElement[]).filter((img) => img.naturalWidth === 0).length),
    )
    .toBe(0);
});
