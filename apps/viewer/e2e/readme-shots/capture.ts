import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { ActivityPage, Home, Me, Thread } from "@artifacts/schema";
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
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/threads") && response.request().method() === "POST",
  );
  await sheet.getByRole("button", { name: "Post" }).click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  await expect(sheet).toHaveCount(0);
  return String(Thread.parse(await response.json()).n);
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
  await tap(page, bounds.x + bounds.width * 0.5, bounds.y + bounds.height * 0.795);
  const pinNumber = await post(page, pinned);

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
  const quoteNumber = await post(page, "Can we check this again after the next firmware build?");
  await expect(page.locator("mark.hl")).toHaveText(quote);
  return { pinNumber, quoteNumber };
}

async function screenshot(page: Page, style?: string) {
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
  return page.screenshot({ animations: "disabled", caret: "hide", style });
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
  expect(queue).toHaveLength(3);
  expect(queue.find((card) => `/${card.project}/${card.slug}` === camera)?.latestVersion).toBe(2);
  expect(ActivityPage.parse(await activity.json()).items.some((item) => item.kind === "fixed")).toBe(true);
  const morning = new Date();
  if (morning.getHours() >= 9) morning.setDate(morning.getDate() + 1);
  morning.setHours(9, 41, 0, 0);
  await page.clock.setFixedTime(morning);
  await page.goto("/");
  await expect(page.locator(".home-note")).toContainText(
    "Since you last looked, there were 2 new versions and 1 comment, and 3 items are waiting on you.",
  );
  await expect(page.getByRole("heading", { name: "Needs you" })).toBeInViewport();
  const covers = page.locator(".home-needs-list .cover img");
  await expect(covers).toHaveCount(3);
  for (const cover of await covers.all()) await decode(cover);
  await decode(page.locator(".home-lead .cover img"));
  // Keep the next story's text below the handset crop, where the floating tab bar would obscure it.
  const homeImage = await screenshot(
    page,
    ".home-lead .cover { aspect-ratio: 1.7 } .home-lead .cover img { object-fit: cover }",
  );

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
  await expect(
    desktopPage.getByRole("navigation", { name: "Artifact navigation" }).getByRole("link", { name: "Home" }),
  ).toBeVisible();
  await desktopPage.keyboard.press("0");
  await settle(desktopPage);
  for (const frame of await desktopPage.locator(".fr img").all()) {
    await expect(frame).toBeInViewport({ ratio: 1 });
  }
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
  return { home: homeImage, pin, thread: threadImage, desktop, quote: quoteImage, compare };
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
    const { pinNumber, quoteNumber } = await seedReview(phone);

    const fieldwork = join(temp, "fieldwork");
    await writeFieldNotes(fieldwork);
    const illustration = await browser.newPage({ viewport: { width: 760, height: 420 } });
    const marsh = await Bun.file(join(fieldwork, "marsh.svg")).text();
    await illustration.setContent(
      `<style>body{margin:0}svg{display:block;width:100vw;height:100vh}</style>${marsh}`,
    );
    await illustration.screenshot({ path: join(fieldwork, "marsh.png") });
    await illustration.close();
    await cli(fieldwork, "publish", "-m", "Added the dusk walkthrough");
    const duskSeen = phone.waitForResponse(
      (response) =>
        response.url().endsWith("/seen") && response.request().method() === "POST" && response.ok(),
    );
    await phone.goto("/fieldwork/dusk-study");
    await duskSeen;
    let lastVisit = 0;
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
      if (template === "presentation") lastVisit = Date.now();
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
    await cli(cameraDir, "reply", quoteNumber, "I’ll run another latency check after the firmware update.");
    await cli(cameraDir, "reply", pinNumber, fixed, "--fixed");

    const identity = await phone.request.get("/api/me");
    expect(identity.ok()).toBe(true);
    const { person } = Me.parse(await identity.json());
    await phone.addInitScript(({ key, since }) => localStorage.setItem(key, String(since)), {
      key: `artifacts.home.last-visit.${person.id}`,
      since: lastVisit,
    });
    const shots = await captureReview(browser, phone, pinNumber);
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
