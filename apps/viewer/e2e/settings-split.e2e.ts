import { expect, type Page, test } from "@playwright/test";
import { join, overflowsSideways, stranger } from "./helpers.ts";

const GUESTS = "People outside the organization who were given access to an item or a space.";
const PRIMARY =
  "Set by the server's PUBLIC_URL setting. Sign-in links, Google sign-in and share links use it.";
const nav = (page: Page) => page.getByRole("navigation", { name: "Settings" });

async function screenshot(page: Page, name: string, device: string) {
  if (process.env.E2E_SETTINGS_SHOTS !== "1") return;
  if (device === "desktop") await page.mouse.move(0, 0);
  await page.screenshot({
    animations: "disabled",
    scale: "css",
    path: `../../docs/mocks/shots/20-settings-${name}-${device}.png`,
  });
}

async function addGuest(page: Page, name: string, email: string) {
  const origin = new URL(page.url()).origin;
  const item = await page.request.get("/api/artifacts/by-slug/camerabuddy/roadmap");
  expect(item.ok()).toBe(true);
  const { id } = await item.json();
  const invite = await page.request.post(`/api/artifacts/${id}/access`, {
    headers: { Origin: origin },
    data: { email, permission: "view" },
  });
  expect(invite.ok()).toBe(true);
  const { url } = await invite.json();
  const browser = page.context().browser();
  if (!browser) throw new Error("The guest needs a browser context.");
  const context = await stranger(browser);
  try {
    const token = new URL(url).pathname.split("/").pop();
    const accepted = await context.request.post(`${origin}/api/invites/${token}/accept`, {
      headers: { Origin: origin },
      data: { name, password: "guest fixture password" },
    });
    expect(accepted.ok()).toBe(true);
  } finally {
    await context.close();
  }
}

test.use({ colorScheme: "light" });

test("an administrator sees both groups and can navigate organization settings", async ({ page }, info) => {
  const phone = info.project.name === "iphone";
  const device = phone ? "iphone" : "desktop";
  await page.setViewportSize(phone ? { width: 393, height: 852 } : { width: 1280, height: 800 });
  await page.goto("/settings");
  await expect(nav(page).getByRole("heading", { name: "Your account" })).toBeVisible();
  await expect(nav(page).getByRole("heading", { name: "Organization" })).toBeVisible();
  await expect(nav(page).getByRole("link", { name: /^Profile/ })).toHaveAttribute(
    "href",
    "/settings/profile",
  );
  const passkey = expect(page.getByRole("button", { name: "Add a passkey" }));
  if (phone) await passkey.toBeHidden();
  else await passkey.toBeVisible();
  expect(await overflowsSideways(page)).toBe(false);
  await screenshot(page, "index", device);

  await nav(page)
    .getByRole("link", { name: /^General/ })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Organization" })).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Mochahub");
  if (phone) {
    await expect(nav(page)).toBeHidden();
  } else {
    await expect(nav(page).getByRole("link", { name: /^General/ })).toHaveAttribute("aria-current", "page");
  }
  await screenshot(page, "organization", device);
  await page.getByRole("button", { name: /^Share links/ }).click();
  const sheet = page.getByRole("dialog", { name: "Share links" });
  await expect(sheet.getByRole("radio", { name: "On", exact: true })).toBeChecked();
  await expect(sheet.getByRole("radio", { name: "Off", exact: true })).not.toBeChecked();
  await sheet.getByRole("button", { name: "Close" }).click();

  if (phone) await page.getByRole("link", { name: "Settings", exact: true }).click();
  await nav(page)
    .getByRole("link", { name: /^People/ })
    .click();
  await expect(page.getByText(GUESTS)).toBeHidden();
  const guest = phone ? "Riley Park" : "Sam Chen";
  await addGuest(page, guest, `settings-guest-${device}-${info.repeatEachIndex}@example.com`);
  await page.getByRole("button", { name: "Guests" }).click();
  await expect(page.getByRole("button", { name: "Guests" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(GUESTS)).toBeVisible();
  await expect(page.getByRole("button", { name: `${guest} Camera Buddy roadmap` })).toBeVisible();
  await screenshot(page, "guests", device);

  if (phone) await page.getByRole("link", { name: "Settings", exact: true }).click();
  await nav(page)
    .getByRole("link", { name: /^Domains/ })
    .click();
  const domains = page.getByRole("main");
  await expect(domains.getByRole("heading", { name: "Primary domain" })).toBeVisible();
  await expect(domains.getByText(PRIMARY)).toBeVisible();
  for (const alias of (process.env.MORE_URLS ?? "")
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean)) {
    await expect(domains.getByRole("heading", { name: "Also answers at" })).toBeVisible();
    await expect(domains.getByText(new URL(alias).host, { exact: true })).toBeVisible();
  }
  await expect(domains.locator("button, input, select, textarea, [contenteditable]")).toHaveCount(0);
  expect(await overflowsSideways(page)).toBe(false);
  await screenshot(page, "domains", device);
});

test("a member sees account settings and cannot open organization pages", async ({ page, browser }, info) => {
  const member = await join(page, browser, `settings-${info.project.name}@example.com`, "Settings member");
  const headers = { Origin: new URL(page.url()).origin };
  const name = `Review team ${info.project.name}`;
  try {
    await member.page.setViewportSize(
      info.project.name === "iphone" ? { width: 393, height: 852 } : { width: 1280, height: 800 },
    );
    await member.page.goto("/settings");
    await expect(nav(member.page).getByRole("heading", { name: "Your account" })).toBeVisible();
    await expect(nav(member.page).getByRole("heading", { name: "Organization" })).toHaveCount(0);
    await nav(member.page)
      .getByRole("link", { name: /^Tokens/ })
      .click();
    await expect(member.page.getByText("You have no command-line tokens.")).toBeVisible();
    await expect(member.page.getByRole("button", { name: "Create token" })).toHaveCount(0);

    await member.page.goto("/settings/org");
    await expect(member.page.getByText("Only admins can change this.")).toBeVisible();

    const created = await page.request.post("/api/teams", { headers, data: { name } });
    expect(created.ok(), await created.text()).toBe(true);
    const { team } = await created.json();
    await member.page.goto("/settings");
    await nav(member.page)
      .getByRole("link", { name: /^Teams/ })
      .click();
    await member.page.getByRole("link", { name: new RegExp(name) }).click();
    await expect(member.page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(member.page.getByRole("button", { name: `Rename ${name}` })).toHaveCount(0);
    const rename = await member.page.request.patch(`/api/teams/${team.slug}`, {
      headers,
      data: { name: "Forbidden rename" },
    });
    expect(rename.status()).toBe(403);

    const title = `Member's deleted page ${info.project.name}`;
    const prepared = await member.page.request.post("/api/publish/prepare", {
      headers,
      data: { project: "camerabuddy", slug: `scoped-trash-${info.project.name}`, title, files: [] },
    });
    expect(prepared.ok(), await prepared.text()).toBe(true);
    const { uploadId, artifactId } = await prepared.json();
    const committed = await member.page.request.post("/api/publish/commit", {
      headers,
      data: {
        uploadId,
        files: {},
        pages: [{ key: "plan", title, kind: "canvas", group: null, position: 0, meta: { boards: [] } }],
        frames: [],
        blocks: [],
      },
    });
    expect(committed.ok(), await committed.text()).toBe(true);
    const deleted = await member.page.request.post(`/api/artifacts/${artifactId}/delete`, { headers });
    expect(deleted.ok(), await deleted.text()).toBe(true);
    const denied = await member.page.request.get("/api/org/deleted");
    expect(denied.status()).toBe(403);

    await member.page.goto("/settings");
    const scoped = member.page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/deleted",
    );
    await nav(member.page).getByRole("link", { name: "Recently deleted" }).click();
    expect((await scoped).ok()).toBe(true);
    await expect(member.page.getByRole("heading", { level: 1, name: "Recently deleted" })).toBeVisible();
    await expect(member.page.getByText(title)).toBeVisible();
    await member.page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(member.page.getByText("Nothing here.")).toBeVisible();
  } finally {
    await member.context.close();
  }
});
