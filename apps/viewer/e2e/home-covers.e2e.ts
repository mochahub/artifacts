import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type ActivityItem, Artifact, type ArtifactCard, Home, type ProjectRow } from "@artifacts/schema";
import { expect, test } from "@playwright/test";
import { overflowsSideways, token } from "./helpers.ts";
import { BASE_URL } from "./stack.ts";

test.use({ serviceWorkers: "block" });

const repo = join(import.meta.dirname, "../../..");
const fixtures = [
  {
    slug: "review-notes",
    title: "Review notes",
    summary: "What we learned from the first round of testing.",
    kind: "article",
    src: "notes.md",
    content: "# Review notes\n\nWhat we learned from the first round of testing.\n",
  },
  {
    slug: "camera-field-guide",
    title: "Camera field guide",
    summary: "A visual guide to camera pairing.",
    kind: "article",
    src: "guide.md",
    content: "# Camera field guide\n\n![The camera pairing screen](pairing.jpg)\n",
  },
  {
    slug: "pairing-prototype",
    title: "Pairing prototype",
    summary: "The first screen of the new connection flow.",
    kind: "prototype",
    src: "index.html",
    content: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #163e37; color: #f1f6ed; font: 30px system-ui; }
main { width: min(70%, 800px); }
h1 { margin: 0; font: bold 94px/1.05 Georgia, serif; }
p { margin: 30px 0; }
button { padding: 14px 24px; background: #d8e9a9; color: #142d23; border: 0; border-radius: 8px; font: inherit; }
</style>
<main><h1>Connect your camera</h1><p>Find nearby cameras and pair over Wi-Fi.</p><button>Find cameras</button></main>`,
  },
] as const;

test("Home prioritizes an image lead, bounds its lists and keeps spaces on phones", async ({
  page,
  request,
}, info) => {
  test.setTimeout(90_000);
  const phone = info.project.name === "iphone";
  const width = phone ? 393 : 1440;
  await page.setViewportSize({ width, height: phone ? 852 : 900 });
  const project = `cover-check-${info.project.name}`;
  const dir = mkdtempSync(join(tmpdir(), "artifacts-home-cover-"));
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    ARTIFACTS_URL: BASE_URL,
    ARTIFACTS_TOKEN: token(),
    ARTIFACTS_HELPER_DIR: join(tmpdir(), "artifacts-test-helper"),
    PLAYWRIGHT_BROWSERS_PATH:
      process.env.PLAYWRIGHT_BROWSERS_PATH ??
      join(
        homedir(),
        process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright",
      ),
  };
  const cards: ArtifactCard[] = [];
  try {
    copyFileSync(join(repo, "fixtures/gallery/img/02-01.jpg"), join(dir, "pairing.jpg"));
    for (const { slug, title, summary, kind, src, content } of fixtures) {
      writeFileSync(join(dir, src), content);
      writeFileSync(
        join(dir, "artifact.json"),
        JSON.stringify({
          project,
          projectName: "Camera pairing",
          slug,
          title,
          summary,
          type: kind === "prototype" ? "design" : "docs",
          pages: [{ id: "main", kind, src }],
        }),
      );
      execFileSync("bun", [join(repo, "packages/cli/src/index.ts"), "publish", "--json"], {
        cwd: dir,
        env,
        encoding: "utf8",
        timeout: 30_000,
      });
      const response = await request.get(`/api/artifacts/by-slug/${project}/${slug}`);
      expect(response.ok(), await response.text()).toBe(true);
      cards.push(Artifact.parse(await response.json()));
    }

    const text = cards[0];
    if (!text) throw new Error("Missing text cover fixture.");
    // Primary image and text covers come from real publishes. Use extra briefs to exercise the limits
    // without adding more publishes to a suite that shares the signed-in person's quota.
    const cardCopies = ["Pairing release checklist", "A faster setup walkthrough", "TestFlight feedback"].map(
      (title, index) => ({
        ...text,
        id: `brief-${index}`,
        slug: `brief-${index}`,
        title,
        cover: { title },
      }),
    );
    const now = new Date("2026-12-05T10:00:00").getTime();
    await page.clock.setFixedTime(now);
    const identity = await request.get("/api/me");
    expect(identity.ok()).toBe(true);
    const { person } = await identity.json();
    const visitKey = `artifacts.home.last-visit.${person.id}`;
    await page.addInitScript(({ key, since }) => localStorage.setItem(key, String(since)), {
      key: visitKey,
      since: now - 6 * 60 * 60_000,
    });
    let textOnly = false;
    await page.route("**/api/home", async (route) => {
      const response = await route.fetch();
      Home.parse(await response.json());
      const stable = [...cards, ...cardCopies].map((card, index) => ({
        ...card,
        agent: "Sam’s Codex",
        publishedAt: new Date(now - (index + 1) * 35 * 60_000).toISOString(),
        counts: { open: index, changedFrames: index * 3, repliesToYou: index === 1 ? 1 : 0 },
      }));
      // Newer review requests fill Needs you, so the front page keeps the real publishes.
      const requests = ["Onboarding copy", "Pairing error states", "Battery warning"].map((title, index) => ({
        ...text,
        id: `request-${index}`,
        slug: `request-${index}`,
        title,
        cover: { title },
        agent: "Sam’s Codex",
        publishedAt: new Date(now - (index + 1) * 5 * 60_000).toISOString(),
        counts: { open: 0, changedFrames: 0, repliesToYou: 0 },
      }));
      await route.fulfill({
        json: {
          waiting: [...requests, ...stable.slice(-3)],
          recent: [text],
          frontPage: textOnly ? [text] : stable,
        },
      });
    });
    await page.route("**/api/projects", async (route) => {
      const response = await route.fetch();
      const projects = (await response.json()) as ProjectRow[];
      const current = projects.find(({ slug }) => slug === project);
      if (!current) throw new Error("Missing cover fixture space.");
      await route.fulfill({
        json: [
          current,
          ...projects.filter(({ slug }) => slug === "camerabuddy"),
          ...["Mobile prototypes", "Release research", "Customer feedback"].map((name, index) => ({
            ...current,
            id: `space-${index}`,
            slug: `space-${index}`,
            name,
          })),
        ],
      });
    });
    await page.route("**/api/activity", async (route) => {
      const items: ActivityItem[] = [
        ...cards.map((card, index) => ({
          kind: "published" as const,
          id: `publish-${index}`,
          actor: "Sam’s Codex",
          agent: "Sam’s Codex",
          artifact: card,
          payload: { version: 1 },
          createdAt: new Date(now - (index + 1) * 35 * 60_000).toISOString(),
        })),
        ...["commented", "replied", "resolved", "commented"].map((kind, index) => ({
          kind: kind as ActivityItem["kind"],
          id: `thread-${index}`,
          actor: index === 1 ? "Sam" : "Ada",
          agent: null,
          you: index === 1,
          artifact: text,
          payload: {},
          createdAt: new Date(now - (index === 3 ? 7 * 60 : 3 * 60 + index * 30) * 60_000).toISOString(),
        })),
      ];
      await route.fulfill({ json: { items, nextCursor: null } });
    });

    await page.goto("/");
    await expect(page.locator(".home-note")).toContainText("Since you last looked");
    // Your own reply isn't news.
    await expect(page.locator(".home-note")).toContainText("3 new versions and 1 comment");
    await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), visitKey)).toBe(String(now));
    await expect(page.locator(".home-needs-list > li")).toHaveCount(3);
    await expect(page.locator(".home-brief:visible")).toHaveCount(phone ? 3 : 4);
    await expect(page.locator(".home-log > li")).toHaveCount(6);
    await expect(page.locator(".home-log .home-person")).toHaveText(["Ada", "You", "Ada"]);
    for (const title of ["Onboarding copy", "Pairing error states", "Battery warning"]) {
      await expect(page.locator(".home-needs-list")).toContainText(title);
      await expect(page.locator(".home-stories")).not.toContainText(title);
    }
    await expect(page.getByRole("link", { name: "See all activity" })).toHaveAttribute("href", "/activity");
    const lead = page.locator(".home-lead");
    await expect(lead.getByRole("link")).toHaveAttribute("href", `/${project}/camera-field-guide`);
    await expect(lead.locator(".home-standfirst")).toHaveText("A visual guide to camera pairing.");
    for (const selector of [".home-lead .cover img", '.home-brief[href$="/pairing-prototype"] .cover img']) {
      const image = page.locator(selector);
      await image.scrollIntoViewIfNeeded();
      await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    }
    const fallback = page.locator('.home-brief[href$="/review-notes"] .cover-text');
    await expect(fallback).toBeVisible();
    await expect(fallback.locator(".cover-title")).toHaveText("Review notes");
    const spaces = page.getByRole("navigation", { name: "Spaces", exact: true });
    if (phone) {
      await expect(spaces).toBeVisible();
      await expect(spaces.getByRole("link", { name: "Camera pairing, 3 new versions" })).toBeVisible();
      expect(await spaces.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    } else {
      await expect(spaces).toBeHidden();
    }
    expect(await overflowsSideways(page)).toBe(false);

    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: info.outputPath(`home-${phone ? "phone" : "desktop"}-${colorScheme}.png`),
        animations: "disabled",
        scale: "css",
        fullPage: !phone,
      });
      if (phone) {
        await page
          .locator("#home-front-title")
          .evaluate((element) => element.scrollIntoView({ block: "start" }));
        await page.screenshot({
          path: info.outputPath(`home-phone-front-${colorScheme}.png`),
          animations: "disabled",
          scale: "css",
        });
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.screenshot({
          path: info.outputPath(`home-phone-end-${colorScheme}.png`),
          animations: "disabled",
          scale: "css",
        });
      }
    }

    await page.getByRole("link", { name: "See all 6 waiting" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Needs you" })).toBeInViewport();
    await expect(page.locator("main .group > a")).toHaveCount(6);
    await page.getByRole("main").getByRole("link", { name: "Home", exact: true }).click();
    await page.getByRole("link", { name: "See all 6 recent items" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Recent items" })).toBeInViewport();
    await expect(page.locator("main .group > a")).toHaveCount(6);

    textOnly = true;
    await page.goto("/");
    await expect(lead.locator(".cover-text .cover-title")).toHaveText("Review notes");
    await expect(lead.locator(".home-standfirst")).toContainText("What we learned");
    await expect(lead.locator("img")).toHaveCount(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    for (const { id } of cards) {
      await request.post(`/api/artifacts/${id}/archive`, { headers: { Origin: BASE_URL } });
    }
  }
});
