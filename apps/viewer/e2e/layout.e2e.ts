import assert from "node:assert/strict";
import { type APIRequestContext, expect, test } from "@playwright/test";
import { auth, chooseMore, OWNER, overflowsSideways, token } from "./helpers.ts";
import { publishFixture, publishPreparedCopy } from "./seed.ts";
import { BASE_URL } from "./stack.ts";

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

test("a space name of one long word breaks or shortens, and nothing runs over", async ({
  page,
  request,
}, info) => {
  const phone = info.project.name === "iphone";
  // 40 characters without a space to break at.
  const name = `studiohandbookforeverybodyinthefirm${phone ? "phone" : "ondsk"}`;
  await publishIn(request, name);
  if (phone) await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(`/${name}`);
  const heading = page.getByRole("heading", { level: 1, name });
  await expect(heading).toBeVisible();
  const share = await page.getByRole("button", { name: "Share", exact: true }).boundingBox();
  const text = await heading.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getBoundingClientRect().right;
  });
  expect(text).toBeLessThanOrEqual(share?.x ?? 0);
  expect(await overflowsSideways(page)).toBe(false);
  if (!phone)
    expect(
      await page.locator("aside.rail").evaluate((element) => {
        const links = [...element.querySelectorAll<HTMLElement>("a")];
        return links.filter((link) => link.scrollWidth > link.clientWidth).map((link) => link.textContent);
      }),
    ).toEqual([]);

  await page.goto(`/${name}/brief/plan`);
  const space = page.getByRole("navigation", { name: "Artifact navigation" }).getByRole("link", { name });
  await expect(space).toHaveCSS("text-overflow", "ellipsis");
  const bar = await page.getByRole("navigation", { name: "Artifact navigation" }).boundingBox();
  const link = await space.boundingBox();
  expect((link?.x ?? 0) + (link?.width ?? 0)).toBeLessThanOrEqual((bar?.x ?? 0) + (bar?.width ?? 0) + 1);
});

test("a person's long team name wraps, and its label stays whole", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const headers = { Origin: BASE_URL };
  const created = await page.request.post("/api/teams", {
    headers,
    data: { name: `Field optics and calibration ${info.project.name}` },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { team } = await created.json();
  try {
    const { person } = await (await page.request.get("/api/me")).json();
    const added = await page.request.put(`/api/teams/${team.slug}/members/${person.id}`, {
      headers,
      data: { role: "member" },
    });
    expect(added.ok(), await added.text()).toBe(true);
    await page.goto("/settings/people");
    await page.locator(".li", { hasText: OWNER.email }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("link", { name: team.name })).toBeVisible();
    const lines = await sheet.locator(".li > .grow .tt").evaluateAll((labels) =>
      labels.map((label) => {
        const range = document.createRange();
        range.selectNodeContents(label);
        return `${label.textContent}: ${range.getClientRects().length}`;
      }),
    );
    expect(lines).toContain("Teams: 1");
    expect(lines.filter((line) => !line.endsWith(": 1"))).toEqual([]);
  } finally {
    await page.request.delete(`/api/teams/${team.slug}`, { headers });
  }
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

test("on a phone, Home's controls and the drawer's are at least 44px to press", async ({ page }, info) => {
  test.skip(info.project.name !== "iphone", "a mouse needs no such room");
  const reach = (selector: string) =>
    page.locator(selector).evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        const spread = Number.parseFloat(getComputedStyle(element, "::after").top) || 0;
        return Math.round(Math.min(box.width, box.height) - 2 * Math.min(0, spread));
      }),
    );
  await page.goto("/");
  await expect(page.locator(".home-log a").first()).toBeVisible();
  for (const selector of [".home-tools > :is(a, button)", ".home-log a"]) {
    const sizes = await reach(selector);
    expect(sizes.length, selector).toBeGreaterThan(0);
    expect(Math.min(...sizes), selector).toBeGreaterThanOrEqual(44);
  }

  await page.goto("/camerabuddy/roadmap/plan");
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await expect(page.locator(".drawer .rail-branch button").first()).toBeVisible();
  for (const selector of [".drawer .rail-branch button", ".drawer .theme-seg button"])
    expect(Math.min(...(await reach(selector))), selector).toBeGreaterThanOrEqual(44);
});
