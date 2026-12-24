import { expect, test } from "@playwright/test";
import { auth, overflowsSideways } from "./helpers.ts";
import { BASE_URL } from "./stack.ts";

test.use({ colorScheme: "light" });

test("filter sheets, clear buttons and quoted tokens refine the same search", async ({
  page,
  request,
}, info) => {
  const phone = info.project.name === "iphone";
  if (!phone) await page.setViewportSize({ width: 1280, height: 800 });
  const title = "Release brief";
  const slug = `release-brief-${info.project.name}`;
  const headers = auth();
  const prepared = await request.post("/api/publish/prepare", {
    headers,
    data: { project: "camerabuddy", slug, title, type: "docs", files: [] },
  });
  expect(prepared.ok()).toBeTruthy();
  const { uploadId, artifactId } = await prepared.json();
  const committed = await request.post("/api/publish/commit", {
    headers,
    data: {
      uploadId,
      tags: ["Release notes"],
      summary: "Review the summary and proposed release dates.",
      files: {},
      pages: [{ key: "plan", title: "Plan", kind: "canvas", group: null, position: 0, meta: { boards: [] } }],
      frames: [],
      blocks: [],
    },
  });
  expect(committed.ok(), await committed.text()).toBeTruthy();
  const origin = { Origin: BASE_URL };
  const edited = await request.patch(`/api/artifacts/${artifactId}`, {
    headers: origin,
    data: { properties: { status: "In review" } },
  });
  expect(edited.ok(), await edited.text()).toBeTruthy();

  await page.goto("/search");
  const filters = page.getByRole("group", { name: "Filters" });
  const input = page.getByRole("textbox", { name: "Search", exact: true });
  const artifactLinks = page.locator(`a[href="/camerabuddy/${slug}"]`);
  const result = artifactLinks.and(page.getByRole("link", { name: `${title} Camera Buddy`, exact: true }));
  await expect(filters.getByRole("button")).toHaveText(["Type", "Tag", "Space", "Owner", "Status"]);
  await filters.getByRole("button", { name: "Tag", exact: true }).click();
  await page.getByRole("dialog", { name: "Tag" }).getByRole("button", { name: "Release notes" }).click();
  await expect(filters.getByRole("button", { name: "Tag Release notes" })).toBeVisible();
  await expect(result).toBeVisible();

  const tokenQuery = 'Release brief type:docs space:"Camera Buddy" owner:me status:"In review"';
  const searched = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/search" && url.searchParams.get("q") === tokenQuery;
  });
  await input.fill(tokenQuery);
  await expect(filters.getByRole("button", { name: "Type Docs" })).toBeVisible();
  await expect(filters.getByRole("button", { name: "Space Camera Buddy" })).toBeVisible();
  await expect(filters.getByRole("button", { name: "Owner Me" })).toBeVisible();
  await expect(filters.getByRole("button", { name: "Status In review" })).toBeVisible();
  expect((await searched).ok()).toBeTruthy();
  await expect(result).toBeVisible();
  await filters.getByRole("button", { name: "Clear tag filter" }).click();
  await expect(filters.getByRole("button", { name: "Tag", exact: true })).toBeVisible();

  await input.fill(`${title} tag:"Missing tag"`);
  await expect(page.getByText("Nothing found.")).toBeVisible();
  await filters.getByRole("button", { name: "Clear tag filter" }).click();
  await expect(input).toHaveValue(title);
  await expect(result).toBeVisible();

  await input.fill("release");
  await filters.getByRole("button", { name: "Space", exact: true }).click();
  const picked = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/search" && url.searchParams.get("space") === "slug:camerabuddy";
  });
  await page
    .getByRole("dialog", { name: "Space" })
    .getByRole("button", { name: /^Camera Buddy(?: camerabuddy)?$/ })
    .click();
  expect((await picked).ok()).toBeTruthy();
  await expect(filters.getByRole("button", { name: "Space Camera Buddy" })).toBeVisible();
  await expect(result).toBeVisible();
  await expect(
    artifactLinks.and(page.getByRole("link", { name: `Release notes ${title}`, exact: true })),
  ).toBeVisible();
  expect(await overflowsSideways(page)).toBe(false);
  const rows = await filters
    .locator(".search-filter")
    .evaluateAll((controls) => new Set(controls.map((control) => control.getBoundingClientRect().top)).size);
  // On a phone, two set filters or one long name can take a second row. Nothing is cut or hidden.
  expect(rows).toBeLessThanOrEqual(phone ? 2 : 1);
  const archived = await request.post(`/api/artifacts/${artifactId}/archive`, { headers: origin });
  expect(archived.ok(), await archived.text()).toBeTruthy();
});
