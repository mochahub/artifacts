import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { ActivityPage, Home } from "@artifacts/schema";
import { type Browser, expect, type Locator, type Page, webkit } from "@playwright/test";
import { chooseMore, join as inviteReviewer, settle, signIn, tap } from "../helpers.ts";
import { fixtureCliEnv } from "../seed.ts";
import { BASE_URL, IPHONE } from "../stack.ts";
import { composeTemplates, installImages, magick, type Shot, stage, templateRows } from "./compose.ts";
import {
  agent,
  camera,
  company,
  exposure,
  fixed,
  owner,
  pinned,
  quote,
  research,
  reviewer,
  writeCamera,
  writeFieldNotes,
} from "./seed.ts";

async function decode(image: Locator) {
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
}

async function picture(page: Page, path: string, kind: "logo" | "owner" | "reviewer") {
  await page.goto(path);
  const png = await page.evaluate((kind) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    const circle = (x: number, y: number, radius: number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    };
    ctx.fillStyle = { logo: "#163c34", owner: "#ecd3a8", reviewer: "#b9d9cc" }[kind];
    ctx.fillRect(0, 0, 128, 128);
    if (kind === "logo") {
      circle(64, 64, 37, "#f6cb75");
      circle(78, 49, 32, "#163c34");
      circle(89, 41, 9, "#f6cb75");
    } else {
      const skin = kind === "owner" ? "#ad7255" : "#88533f";
      const hair = kind === "owner" ? "#593b33" : "#30292d";
      circle(64, 125, 41, kind === "owner" ? "#9e493b" : "#496651");
      circle(64, 51, 30, hair);
      circle(64, 63, 23, skin);
      circle(55, 63, 2, hair);
      circle(73, 63, 2, hair);
      circle(64, 75, 3, "#713c31");
      circle(49, 45, 12, hair);
      circle(63, 43, 12, hair);
    }
    return canvas.toDataURL().split(",")[1] ?? "";
  }, kind);
  await page
    .getByLabel(kind === "logo" ? "Organization logo" : "Profile picture", { exact: true })
    .setInputFiles({
      name: `${kind}.png`,
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    });
  await decode(page.locator(kind === "logo" ? ".logo .identity-photo" : ".av .identity-photo").first());
}

async function post(page: Page, body: string) {
  const sheet = page.getByRole("dialog", { name: "New comment" });
  await sheet.getByLabel("Comment").fill(body);
  await sheet.getByRole("button", { name: "Post" }).click();
  await expect(sheet).toHaveCount(0);
}

async function openExposure(page: Page) {
  await page.goto(exposure);
  const frame = page.locator('.fr[data-frame="exposure-picker"] img');
  await decode(frame);
  await settle(page);
  return frame;
}

async function seedReview(page: Page) {
  const frame = await openExposure(page);
  const bounds = await frame.boundingBox();
  if (!bounds) throw new Error("Exposure frame is off screen");
  await chooseMore(page, "Comment");
  await tap(page, bounds.x + bounds.width * 0.43, bounds.y + bounds.height * 0.8);
  await post(page, pinned);
  const thread = page.getByRole("dialog").filter({ hasText: pinned });
  await expect(thread).toBeVisible();
  const label = await thread.getAttribute("aria-label");
  const threadNumber = label?.match(/\d+/)?.[0];
  if (!threadNumber) throw new Error("Cannot identify the published exposure comment");

  await page.goto(research);
  const paragraph = page.locator("[data-block]").filter({ hasText: quote }).last();
  await expect(paragraph).toBeVisible();
  await paragraph.evaluate((element, text) => {
    const node = element.firstChild;
    const start = node?.textContent?.indexOf(text) ?? -1;
    if (!node || start < 0) throw new Error("Research quotation missing");
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + text.length);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, quote);
  await page.locator(".selbtn").click();
  await post(page, "Can we check this again after the next firmware build?");
  await expect(page.locator("mark.hl")).toHaveText(quote);
  return threadNumber;
}

async function screenshot(page: Page) {
  // WebKit only loads above-fold lazy images. Decode the visible pieces even when the
  // surrounding screen has already finished its network requests.
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images]
        .filter((img) => {
          const box = img.getBoundingClientRect();
          return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight;
        })
        .map((img) => img.decode()),
    );
  });
  await page.mouse.move(0, 0);
  return page.screenshot({ animations: "disabled", caret: "hide" });
}

async function captureReview(
  browser: Browser,
  page: Page,
  threadNumber: string,
): Promise<Record<Shot, Buffer>> {
  const [home, activity] = await Promise.all([
    page.request.get("/api/home"),
    page.request.get("/api/activity"),
  ]);
  const queue = Home.parse(await home.json()).waiting;
  expect(queue.find((card) => `/${card.project}/${card.slug}` === camera)?.latestVersion).toBe(2);
  expect(ActivityPage.parse(await activity.json()).items.some((item) => item.kind === "fixed")).toBe(true);
  await page.goto("/");
  await expect(page.getByRole("link", { name: /Kestrelglass field camera/ }).first()).toBeVisible();
  const inbox = await screenshot(page);

  await page.emulateMedia({ colorScheme: "dark" });
  await openExposure(page);
  const marker = page.locator(".pin").filter({ hasText: threadNumber }).first();
  await expect(marker).toBeVisible();
  const pin = await screenshot(page);
  await marker.click();
  const thread = page.getByRole("dialog").filter({ hasText: fixed });
  await expect(thread.getByText("Fixed in v2", { exact: true })).toBeVisible();
  await decode(thread.getByRole("img", { name: "The area this comment points at" }));
  const threadImage = await screenshot(page);

  const wide = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
    reducedMotion: "reduce",
    storageState: await page.context().storageState(),
  });
  wide.setDefaultTimeout(12_000);
  const desktopPage = await wide.newPage();
  await openExposure(desktopPage);
  const comments = desktopPage.getByRole("complementary", { name: "Comments" });
  await comments.getByRole("button", { name: "Fixed 1", exact: true }).click();
  await expect(comments.getByText(pinned)).toBeVisible();
  await settle(desktopPage);
  const desktop = await screenshot(desktopPage);
  await wide.close();

  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(research);
  await expect(page.locator("mark.hl")).toHaveText(quote);
  const quoteImage = await screenshot(page);

  await page.goto(`${camera}/compare?from=1&to=2`);
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  const regions = page.locator(".diff .region");
  await expect(regions).toHaveCount(2);
  await expect(regions.first()).toBeInViewport();
  await expect(regions.last()).toBeInViewport();
  const compare = await screenshot(page);
  return { inbox, pin, thread: threadImage, desktop, quote: quoteImage, compare };
}

export async function capture(repo: string, temp: string, setupToken: string) {
  const cliPath = join(repo, "packages/cli/src/index.ts");
  const cliEnv = fixtureCliEnv(temp, "", agent, join(temp, "renderer"));
  const cli = async (cwd: string, ...args: string[]) => {
    const child = Bun.spawn(["bun", cliPath, ...args], {
      cwd,
      env: cliEnv,
      stdout: "inherit",
      stderr: "inherit",
    });
    if ((await child.exited) !== 0) throw new Error(`CLI command failed: ${args.join(" ")}`);
  };
  const response = await fetch(`${BASE_URL}/api/setup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ setupToken, orgName: company, clientName: "Capture fixture", ...owner }),
  });
  if (!response.ok) throw new Error(`Claim failed: ${await response.text()}`);
  const { token } = (await response.json()) as { token: string };
  cliEnv.ARTIFACTS_TOKEN = token;

  // Initialize and render the actual starter templates. The first render also installs WebKit
  // in the shared browser cache if this is the machine's first capture.
  const templates = new Map<string, string>();
  for (const name of new Set(templateRows.flatMap((row) => row.map(([name]) => name)))) {
    const dir = join(temp, name);
    await mkdir(dir);
    await cli(dir, "init", "--in-repo", "--template", name, "--project", "templates");
    await cli(dir, "render");
    templates.set(name, dir);
  }
  await composeTemplates(temp, templates);

  const browser = await webkit.launch();
  try {
    const context = await browser.newContext({
      baseURL: BASE_URL,
      ...IPHONE,
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    context.setDefaultTimeout(12_000);
    const admin = await context.newPage();
    await signIn(admin, owner.email, owner.password);
    await expect(admin.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
    await picture(admin, "/settings/brand", "logo");
    await picture(admin, "/settings/profile", "owner");
    const { page } = await inviteReviewer(admin, browser, reviewer.email, reviewer.name);
    // The invite helper exercises the real join UI in a fresh context. Reuse its session on the phone.
    const phoneContext = await browser.newContext({
      baseURL: BASE_URL,
      ...IPHONE,
      colorScheme: "light",
      reducedMotion: "reduce",
      storageState: await page.context().storageState(),
    });
    phoneContext.setDefaultTimeout(12_000);
    const phone = await phoneContext.newPage();
    await phone.addInitScript(() => localStorage.setItem("artifacts.install-asked", "1"));
    await picture(phone, "/settings/profile", "reviewer");

    const cameraDir = join(temp, "camera");
    await writeCamera(cameraDir, 1);
    await cli(cameraDir, "publish", "-m", "Exposure picker ready for review");
    const threadNumber = await seedReview(phone);

    const fieldwork = join(temp, "fieldwork");
    await writeFieldNotes(fieldwork);
    await magick(join(fieldwork, "marsh.svg"), "-strip", join(fieldwork, "marsh.png"));
    await cli(fieldwork, "publish", "-m", "Added the dusk walkthrough");
    for (const [template, project, title, type] of [
      ["design-review", "wayfinding", "Trail marker exploration", "design"],
      ["presentation", "fieldwork", "Marsh survey readout", "slides"],
    ] as const) {
      const dir = templates.get(template);
      if (!dir) throw new Error(`Missing template: ${template}`);
      const manifest = join(dir, "artifact.json");
      await Bun.write(
        manifest,
        JSON.stringify({
          ...(await Bun.file(manifest).json()),
          project,
          projectName: project === "fieldwork" ? "Fieldwork" : "Wayfinding",
          type,
          title,
          summary:
            template === "presentation"
              ? "A short readout from the marsh survey."
              : "Review the route from arrival to the reed bank.",
        }),
      );
      const board = Bun.file(join(dir, "boards", template === "presentation" ? "deck.html" : "journey.html"));
      const source = await board.text();
      await Bun.write(
        board,
        template === "presentation"
          ? source
              .replace("Say the point of this talk in a line", "Marsh survey readout")
              .replace("Your name, the date", owner.name)
              .replaceAll("Talk title", "Marsh survey")
          : source
              .replace("What this journey has to do", "From trailhead to reed bank")
              .replace(
                "Who it's for, and the moment they arrive here.",
                "A marked route for survey crews arriving before sunset.",
              )
              .replace("What changed since the last review.", "The reed bank is now the final stop.")
              .replace(
                "Which direction should we build, and what would stop us?",
                "Which marker is easier to spot at dusk?",
              ),
      );
      await cli(dir, "publish", "-m", "Ready for a first pass");
    }

    await writeCamera(cameraDir, 2);
    await cli(
      cameraDir,
      "publish",
      "-m",
      "Stop labels now read in daylight",
      "--note",
      "mocks/exposure-picker=Stop labels now read in daylight",
    );
    await cli(cameraDir, "reply", threadNumber, fixed, "--fixed");

    const shots = await captureReview(browser, phone, threadNumber);
    for (const [name, height] of [
      ["hero", 963],
      ["review-loop", 1053],
    ] as const) {
      const composite = await browser.newPage({ viewport: { width: 1800, height } });
      await composite.setContent(stage(shots, name === "hero"));
      const png = join(temp, `${name}.png`);
      await composite.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.images].map((img) => img.decode()));
      });
      await composite.screenshot({ path: png });
      await magick(
        png,
        "-strip",
        "-sampling-factor",
        "4:4:4",
        "-quality",
        name === "hero" ? "94" : "91",
        join(temp, `${name}.jpg`),
      );
      await composite.close();
    }
    await installImages(repo, temp);
  } finally {
    await browser.close();
  }
}
