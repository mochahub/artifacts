import { expect, type Locator, type Page, test } from "@playwright/test";
import { overflowsSideways, token } from "./helpers.ts";
import { publishCopy } from "./seed.ts";
import { IPHONE } from "./stack.ts";

const DESKTOP = { width: 1280, height: 800 };

async function upload(page: Page, label: string, kind: "logo" | "avatar") {
  const png = await page.evaluate((kind) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    const circle = (x: number, y: number, radius: number, color: string) => {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
    };
    ctx.fillStyle = kind === "logo" ? "#213b32" : "#dac9bf";
    ctx.fillRect(0, 0, 128, 128);
    if (kind === "logo") {
      circle(64, 64, 35, "#f3e6c8");
      circle(79, 52, 26, "#213b32");
      circle(87, 37, 8, "#f3e6c8");
    } else {
      circle(64, 126, 43, "#453933");
      circle(64, 52, 29, "#332820");
      circle(64, 61, 23, "#ae6c53");
      circle(55, 60, 2, "#332820");
      circle(73, 60, 2, "#332820");
      ctx.fillStyle = "#332820";
      ctx.fillRect(43, 39, 40, 12);
    }
    return canvas.toDataURL("image/png").split(",")[1] ?? "";
  }, kind);
  await page.getByLabel(label, { exact: true }).setInputFiles({
    name: `${kind}.png`,
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
}

async function decoded(image: Locator) {
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(128);
  const src = await image.getAttribute("src");
  expect(src).toMatch(/^\/api\/images\//);
  return src;
}

async function shot(page: Page, subject: string, size: "iphone" | "desktop") {
  await expect(overflowsSideways(page)).resolves.toBe(false);
  await page.screenshot({
    animations: "disabled",
    scale: "css",
    path: `../../docs/mocks/shots/21-brand-${subject}-${size}.png`,
  });
}

test("uploads an organization logo and a picture, and shows them in the rail and a comment", async ({
  browser,
  page,
  baseURL,
}, info) => {
  // One run changes the org and signs in as the same person at both viewport sizes.
  test.skip(info.project.name !== "iphone", "captures both sizes in the iPhone project");
  test.setTimeout(90_000);
  const desktop = await browser.newContext({
    baseURL,
    viewport: DESKTOP,
    storageState: await page.context().storageState(),
  });
  const signedOut = await browser.newContext({
    baseURL,
    ...IPHONE,
    storageState: { cookies: [], origins: [] },
  });
  try {
    await page.goto("/settings/brand");
    await expect(page.getByRole("heading", { name: "Brand", exact: true })).toBeVisible();
    await upload(page, "Organization logo", "logo");
    const logoUrl = await decoded(page.locator(".logo .identity-photo"));
    await shot(page, "settings", "iphone");

    const wide = await desktop.newPage();
    await wide.goto("/settings/brand");
    expect(await decoded(wide.locator(".logo .identity-photo"))).toBe(logoUrl);
    await shot(wide, "settings", "desktop");

    await page.goto("/settings/profile");
    await expect(page.getByRole("heading", { name: "Profile", exact: true })).toBeVisible();
    await expect(page.getByLabel("Email")).not.toBeEditable();
    await upload(page, "Profile picture", "avatar");
    const pictureUrl = await decoded(page.locator(".av .identity-photo"));
    await shot(page, "profile", "iphone");
    await wide.goto("/settings/profile");
    expect(await decoded(wide.locator(".av .identity-photo"))).toBe(pictureUrl);
    await shot(wide, "profile", "desktop");

    await wide.goto("/");
    expect(await decoded(wide.locator(".rail .logo .identity-photo"))).toBe(logoUrl);
    expect(await decoded(wide.getByRole("link", { name: "Settings" }).locator(".identity-photo"))).toBe(
      pictureUrl,
    );
    await expect(wide.getByRole("heading", { name: "Waiting on you" })).toBeVisible();
    await expect(wide.locator(".rail").getByText("Camera Buddy", { exact: true })).toBeVisible();
    await shot(wide, "rail", "desktop");

    const guest = await signedOut.newPage();
    await guest.goto("/sign-in");
    expect(await decoded(guest.locator(".logo .identity-photo"))).toBe(logoUrl);
    await expect(guest.locator('link[rel="icon"]')).toHaveAttribute("href", logoUrl ?? "");
    await shot(guest, "sign-in", "iphone");

    publishCopy("brand-avatars", token());
    const article = "/camerabuddy/brand-avatars/research-02";
    await page.goto(article);
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await page.locator('[data-block="findings/p2"]').click();
    const sheet = page.getByRole("dialog", { name: "New comment" });
    await sheet.getByLabel("Comment").fill("Can we link to the source here?");
    await sheet.getByRole("button", { name: "Post" }).click();

    for (const [view, size] of [
      [page, "iphone"],
      [wide, "desktop"],
    ] as const) {
      if (view === wide) await view.goto(article);
      const mark = view.locator('[data-block="findings/p2"]').getByRole("button", { name: /^Comment \d+$/ });
      const thread = view.getByRole("dialog", { name: /^Comment \d+$/ });
      await expect(mark).toBeVisible();
      if (!(await thread.isVisible())) await mark.click();
      await expect(thread.getByText("Can we link to the source here?")).toBeVisible();
      expect(await decoded(thread.locator(".av .identity-photo"))).toBe(pictureUrl);
      await shot(view, "comment", size);
    }

    await page.goto("/settings/profile");
    await page.getByRole("button", { name: "Remove" }).click();
    await expect(page.locator(".av .identity-photo")).toHaveCount(0);
    await page.goto("/settings/brand");
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.locator(".logo .identity-photo")).toHaveCount(0);
  } finally {
    await Promise.all([desktop.close(), signedOut.close()]);
  }
});
