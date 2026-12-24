import assert from "node:assert/strict";
import { type APIRequestContext, expect, test } from "@playwright/test";
import { auth, chooseMore, token } from "./helpers.ts";
import { publishFixture, publishPreparedCopy } from "./seed.ts";

test.use({ serviceWorkers: "block", colorScheme: "light" });

/** A small artifact in a space of its own, with no pictures to render. */
async function publishIn(request: APIRequestContext, project: string) {
  const prepared = await request.post("/api/publish/prepare", {
    headers: auth(),
    data: { project, slug: "brief", title: "Brief", files: [] },
  });
  expect(prepared.ok(), await prepared.text()).toBe(true);
  const { uploadId } = await prepared.json();
  const committed = await request.post("/api/publish/commit", {
    headers: auth(),
    data: {
      uploadId,
      files: {},
      pages: [{ key: "plan", title: "Plan", kind: "canvas", group: null, position: 0, meta: { boards: [] } }],
      frames: [],
      blocks: [],
    },
  });
  expect(committed.ok(), await committed.text()).toBe(true);
}

test("Share: Copy link keeps to one line beside Reset, and a level shows whole", async ({ page }, info) => {
  const phone = info.project.name === "iphone";
  await page.setViewportSize(phone ? { width: 375, height: 812 } : { width: 1280, height: 800 });
  const slug = `share-fit-${info.project.name}`;
  publishPreparedCopy(slug, token());
  await page.goto(`/camerabuddy/${slug}/plan`);
  await chooseMore(page, "Share");
  await page.getByRole("button", { name: "Change general access" }).click();
  await page.getByRole("button", { name: /^Anyone with the link/ }).click();
  await expect(page.getByRole("button", { name: "Reset", exact: true })).toBeVisible();
  const copy = await page.getByRole("button", { name: "Copy link" }).boundingBox();
  const reset = await page.getByRole("button", { name: "Reset", exact: true }).boundingBox();
  assert(copy && reset);
  // One line: 52 px is a button's height on a phone, 34 px in a desktop dialog. Two lines are taller.
  expect(copy.height).toBeLessThanOrEqual(phone ? 52 : 34);
  expect(copy.width).toBeGreaterThan(reset.width);

  const level = page.getByLabel("Level for who you add");
  await expect(level).toHaveValue("comment");
  expect(await level.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect((await level.boundingBox())?.height).toBeGreaterThanOrEqual(44);
});

test("Details lists only what the item has", async ({ page }) => {
  await page.goto("/camerabuddy/roadmap/plan");
  await chooseMore(page, "Details");
  const details = page.getByRole("dialog", { name: "Details" });
  await expect(details.getByText("Folder", { exact: true })).toBeVisible();
  await expect(details.getByText("—")).toHaveCount(0);
});

test("a space without folders has no Folders heading", async ({ page, request }, info) => {
  const project = `plain-${info.project.name}`;
  await publishIn(request, project);
  await page.goto(`/${project}`);
  await expect(page.getByRole("heading", { name: "Items" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Folders" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New folder" })).toBeVisible();
});

test("a link with no style of its own takes the colour of the words around it", async ({ page }) => {
  await page.goto("/nowhere/at-all");
  const link = page.getByRole("link", { name: "Go to Home" });
  await expect(link).toBeVisible();
  const [own, around] = await link.evaluate((el) =>
    [el, el.parentElement as Element].map((node) => getComputedStyle(node).color),
  );
  expect(own).toBe(around);
});

test("a gallery's picture takes focus, and gives it back when it closes", async ({ page }, info) => {
  const slug = `gal-focus-${info.project.name}`;
  publishFixture("gallery", slug, token());
  await page.goto(`/demo/${slug}/photos`);
  const opener = page.getByRole("button", { name: "Second take" });
  await opener.focus();
  await page.keyboard.press("Enter");
  const light = page.locator(".light");
  await expect(light).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(light).toHaveCount(0);
  await expect(opener).toBeFocused();
});
