import { expect, test } from "@playwright/test";
import { box, chooseMore, moreItem, openMore, shot, token } from "./helpers.ts";
import { publishCopy, publishPreparedCopy } from "./seed.ts";
import { BASE_URL } from "./stack.ts";

test.describe.configure({ timeout: 120_000 });

test("archive shows the banner and stops comments; unarchive undoes it", async ({ page }, info) => {
  const slug = `arch-${info.project.name}`;
  publishCopy(slug, token());
  await page.goto(`/camerabuddy/${slug}`);
  await chooseMore(page, "Archive or delete");
  await shot(page, "07-1-menu");
  await page.getByRole("button", { name: /^Archive/ }).click();
  await expect(page.getByText(/^Archived on .*Read-only\.$/)).toBeVisible();
  await shot(page, "07-5-archived");
  await page.goto(`/camerabuddy/${slug}/plan`);
  await expect(page.locator(".viewer-note")).toHaveText(/^Archived on .*Comments are closed\.$/);
  const archived = await openMore(page);
  await expect(archived.getByText(/^Archived on .*Read-only\.$/)).toBeVisible();
  await expect(moreItem(archived, "Comment")).toHaveCount(0);
  await page.goto("/camerabuddy");
  await page.getByRole("button", { name: "Archived" }).click();
  // The iPhone and desktop runs share a project, so this looks for its own.
  await expect(page.getByText(`Roadmap ${slug}`)).toBeVisible();
  await shot(page, "07-4-archived-filter");
  await page.goto(`/camerabuddy/${slug}`);
  await chooseMore(page, "Unarchive");
  await expect(page.getByText(/^Archived on/)).toHaveCount(0);
});

test("delete, the deleted link, Deleted items and restore", async ({ page }, info) => {
  const slug = `del-${info.project.name}`;
  publishCopy(slug, token());
  await page.goto(`/camerabuddy/${slug}`);
  await chooseMore(page, "Archive or delete");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Delete/ })
    .click();
  await expect(page.getByText("Share links stop now")).toBeVisible();
  await shot(page, "07-2-delete");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page).toHaveURL(/\/camerabuddy$/);

  await page.goto(`/camerabuddy/${slug}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This artifact was deleted");
  await shot(page, "07-6-deleted-link");
  // Every link to it says so, not only its front page (SPEC §5.5, "Its links").
  await page.goto(`/camerabuddy/${slug}/compare?from=1&to=1`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This artifact was deleted");

  await page.goto("/settings/deleted");
  const deleted = page.getByRole("main");
  await expect(deleted.getByRole("heading", { name: "Deleted items" })).toBeVisible();
  const row = deleted.locator(".li").filter({ hasText: `Roadmap ${slug}` });
  await expect(row.getByText("30 days left")).toBeVisible();
  await shot(page, "07-3-recently-deleted");
  await page.getByRole("button", { name: "Delete all now" }).click();
  await expect(page.getByRole("dialog").getByText("This can't be undone.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await row.getByRole("button", { name: "Restore" }).click();
  await expect(row).toHaveCount(0);
  await page.goto(`/camerabuddy/${slug}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Camera Buddy roadmap");
  await expect(page).toHaveTitle(`Plan – Roadmap ${slug} – Mochahub`);
});

test("version history: preview, name, restore and compare", async ({ page }, info) => {
  const slug = `ver-${info.project.name}`;
  publishPreparedCopy(slug, token(), true);
  await page.goto(`/camerabuddy/${slug}`);
  await chooseMore(page, "Version history");
  const sheet = page.getByRole("dialog", { name: "Version history" });
  await sheet.getByRole("button", { name: /^v1/ }).click();
  await shot(page, "01-6-version-open");
  await sheet.getByRole("button", { name: "Name" }).click();
  await sheet.getByLabel("Version name").fill("First draft");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet.getByText("First draft")).toBeVisible();
  await sheet.getByRole("link", { name: "Compare" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("v1 and v2");
  await expect(page.locator(".tt", { hasText: /^Live view$/ })).toBeVisible();

  await page.goto(`/camerabuddy/${slug}`);
  await chooseMore(page, "Version history");
  await sheet.getByRole("button", { name: /^v1/ }).click();
  await sheet.getByRole("button", { name: "Restore" }).click();
  await expect(sheet).toHaveCount(0);
  await page.reload();
  const menu = await openMore(page);
  await expect(menu.locator(".vchip, .desktop-menu-version")).toHaveText("v3");
});

test("move an item to a folder from its page", async ({ page }, info) => {
  const slug = `move-${info.project.name}`;
  const folder = `Review ${info.project.name}`;
  publishCopy(slug, token());
  const created = await page.request.post("/api/projects/camerabuddy/folders", {
    headers: { Origin: BASE_URL },
    data: { name: folder },
  });
  expect(created.ok()).toBe(true);

  await page.goto(`/camerabuddy/${slug}`);
  await chooseMore(page, "Details");
  const details = page.getByRole("dialog", { name: "Details" });
  await details.getByRole("button", { name: "Move to" }).click();
  const move = page.getByRole("dialog", { name: "Move to" });
  await move.getByLabel("Folder").selectOption({ label: folder });
  await move.getByRole("button", { name: "Move item" }).click();
  await expect(move).toHaveCount(0);
  await expect(details.getByText(folder, { exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/camerabuddy/${slug}/plan$`));
});

test("activity lists what happened, and filters", async ({ page }) => {
  await page.goto("/activity");
  // Any publish: later suites publish enough to push the fixture's own past the first 50.
  await expect(page.getByText(/ published /).first()).toBeVisible();
  await shot(page, "05-5-activity");
  // In the page's column, a filter that takes spare height swells whenever the list is short.
  expect((await box(page, ".seg")).h).toBeLessThan(52);
  await page.getByRole("button", { name: "Agents" }).click();
  await expect(page.locator(".av.agent").first()).toBeVisible();
});

test("compare: side by side, swipe, and changes with numbered regions", async ({ page }, info) => {
  const slug = `cmp-${info.project.name}`;
  publishPreparedCopy(slug, token(), true);
  await page.goto(`/camerabuddy/${slug}/compare?from=1&to=2`);
  await expect(page.getByRole("button", { name: "Side by side" })).toBeVisible();
  await expect(page.locator(".diff .pair img").first()).toBeVisible();
  await page.getByRole("button", { name: "Swipe" }).click();
  await expect(page.locator(".diff .swipe input").first()).toBeVisible();
  await page.getByRole("button", { name: "Changes" }).click();
  await expect(page.locator(".diff .region").first()).toBeVisible();
  await shot(page, "compare-changes", { desktop: true });
});
