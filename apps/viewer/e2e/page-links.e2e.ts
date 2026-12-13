import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type FrameLocator, type Page, test } from "@playwright/test";
import { auth, nextPress, openMore, token, watchErrors } from "./helpers.ts";
import { publishFixture } from "./seed.ts";

// A free-form page owns its navigation (08): the viewer draws no page switcher over it, and opens what
// the page's own links name.
test.describe.configure({ timeout: 120_000, mode: "serial" });
const slugFor = (project: string) => `linked-${project}`;
const live = (page: Page): FrameLocator => page.frameLocator("iframe.live");
const film = (page: Page) => live(page).getByRole("heading", { name: "The lighthouse film" });

test("a page's own links open the artifact's other pages, and Back returns", async ({ page }, info) => {
  const slug = slugFor(info.project.name);
  publishFixture("linked-pages", slug, token());
  const errors = watchErrors(page);
  await page.goto(`/demo/${slug}/film`);
  await expect(film(page)).toBeVisible();
  // Nothing of the viewer's lists the pages on the page itself.
  await expect(page.getByRole("navigation", { name: "Pages" })).toHaveCount(0);
  await expect(page.locator("iframe.live")).toHaveAttribute("sandbox", "allow-scripts");

  await live(page).getByRole("link", { name: "How it was made" }).click();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/making$`));
  await expect(live(page).getByRole("heading", { name: "How it was made" })).toBeVisible();

  await nextPress(page);
  await live(page).getByRole("link", { name: "Back to the film" }).click();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/film$`));
  await expect(film(page)).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/making$`));
  await expect(live(page).getByRole("heading", { name: "How it was made" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("from one free-form page to the next the frame stays, and so do the bar and the sidebar", async ({
  page,
}, info) => {
  const slug = slugFor(info.project.name);
  let tokens = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/content-token")) tokens += 1;
  });
  await page.goto(`/demo/${slug}/film`);
  await expect(film(page)).toBeVisible();
  const frame = await page.locator("iframe.live").elementHandle();
  const bar = await page.locator(".viewer-bar").elementHandle();
  const entries = await page.evaluate(() => history.length);
  const same = async () => ({
    frame: await page.evaluate((el) => el === document.querySelector("iframe.live"), frame),
    bar: await page.evaluate((el) => el === document.querySelector(".viewer-bar"), bar),
  });

  // A link that names a place on the other page still lands there.
  await live(page).getByRole("link", { name: "The method" }).click();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/making#method$`));
  await expect(live(page).getByRole("heading", { name: "How it was made" })).toBeVisible();
  await expect(page).toHaveTitle(/^How it was made – /);
  expect(await same()).toEqual({ frame: true, bar: true });
  // One press, one entry: the frame's own navigation adds none, or Back would move it alone.
  expect(await page.evaluate(() => history.length)).toBe(entries + 1);

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/film$`));
  await expect(film(page)).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/making#method$`));
  await expect(live(page).getByRole("heading", { name: "How it was made" })).toBeVisible();
  expect(await same()).toEqual({ frame: true, bar: true });
  expect(tokens).toBe(1);

  // To a page of another kind the frame goes, and the bar is still the same one.
  await page.goBack();
  await expect(film(page)).toBeVisible();
  await nextPress(page);
  await live(page).getByRole("link", { name: "Notes" }).click();
  await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
  await expect(page.locator("iframe.live")).toHaveCount(0);
  expect((await same()).bar).toBe(true);
});

test("a link reaches a page with no file by its id, and that page's links come back", async ({
  page,
}, info) => {
  const slug = slugFor(info.project.name);
  await page.goto(`/demo/${slug}/film`);
  await live(page).getByRole("link", { name: "Notes" }).click();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/notes$`));
  await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
  await page.getByRole("link", { name: "how it was made" }).click();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/making$`));
  await expect(live(page).getByRole("heading", { name: "How it was made" })).toBeVisible();
});

test("a jump within the page and a file that is no page stay in the frame", async ({ page }, info) => {
  const slug = slugFor(info.project.name);
  await page.goto(`/demo/${slug}/film`);
  await live(page).getByRole("link", { name: "Jump to the credits" }).click();
  await expect(live(page).getByText("Credits", { exact: true })).toBeInViewport();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/film$`));

  await live(page).getByRole("link", { name: "Appendix" }).click();
  await expect(live(page).getByRole("heading", { name: "Appendix" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/film$`));
  await live(page).getByRole("link", { name: "Back to the film" }).click();
  await expect(film(page)).toBeVisible();
});

test("a link to another site opens a tab that can't reach back", async ({ page, context }, info) => {
  const slug = slugFor(info.project.name);
  await context.route("http://outside.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Outside</h1>" }),
  );
  await page.goto(`/demo/${slug}/film`);
  await expect(film(page)).toBeVisible();
  const [tab] = await Promise.all([
    page.waitForEvent("popup"),
    live(page).getByRole("link", { name: "Open the shared folder" }).click(),
  ]);
  await tab.waitForLoadState();
  expect(tab.url()).toBe("http://outside.test/folder");
  expect(await tab.evaluate(() => window.opener)).toBeNull();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/film$`));
  await tab.close();
});

test("a link to a stored file saves it, from a free-form page and from an article", async ({
  page,
  request,
}, info) => {
  const slug = slugFor(info.project.name);
  const found = await request.get(`/api/artifacts/by-slug/demo/${slug}`, { headers: auth() });
  const { id } = (await found.json()) as { id: string };
  // Stored as a video: without the viewer's say-so the browser would play it in place of the viewer.
  const stored = await request.put(`/api/artifacts/${id}/files/shared/cut.mp4`, {
    headers: { ...auth(), "Content-Type": "video/mp4" },
    data: Buffer.from("not really a film"),
  });
  expect(stored.ok()).toBe(true);
  // The pages name the file by the artifact's id, which only exists once it is published.
  publishFixture("linked-pages", slug, token(), (dir) => {
    for (const name of ["index.html", "notes.md"]) {
      const file = join(dir, name);
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace("/api/artifacts/unknown/", `/api/artifacts/${id}/`),
      );
    }
  });

  await page.goto(`/demo/${slug}/film`);
  const [saved] = await Promise.all([
    page.waitForEvent("download"),
    live(page).getByRole("link", { name: "Download the cut" }).click(),
  ]);
  expect(saved.suggestedFilename()).toBe("cut.mp4");
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/film$`));
  await expect(film(page)).toBeVisible();

  await page.goto(`/demo/${slug}/notes`);
  const [again] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "download the cut" }).click(),
  ]);
  expect(again.suggestedFilename()).toBe("cut.mp4");
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/notes$`));
});

test("a page that was folded into another keeps its old address, and the menu still lists pages", async ({
  page,
}, info) => {
  const slug = slugFor(info.project.name);
  await page.goto(`/demo/${slug}/files`);
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/film$`));
  await expect(film(page)).toBeVisible();
  // One of its pages is an article, so More lists them all.
  const more = await openMore(page);
  await more.getByText("How it was made", { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/making$`));
});
