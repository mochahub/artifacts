import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type ArtifactCard, Home, type ProjectRow } from "@artifacts/schema";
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

test("Home shows article and prototype images and a text cover for an article without a picture", async ({
  page,
  request,
}, info) => {
  test.setTimeout(90_000);
  const phone = info.project.name === "iphone";
  const width = phone ? 393 : 1280;
  await page.setViewportSize({ width, height: phone ? 852 : 800 });
  await page.emulateMedia({ colorScheme: phone ? "light" : "dark" });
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
  const published: string[] = [];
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
      published.push(((await response.json()) as ArtifactCard).id);
    }

    // Keep screenshots consistent while other specs publish into the same stack. The cover descriptors
    // and the image requests still come from the real API.
    await page.route("**/api/home", async (route) => {
      const response = await route.fetch();
      const home = Home.parse(await response.json());
      await route.fulfill({
        json: { waiting: home.waiting.filter((card) => card.project === project), recent: [] },
      });
    });
    await page.route("**/api/projects", async (route) => {
      const response = await route.fetch();
      const projects = (await response.json()) as ProjectRow[];
      await route.fulfill({
        json: projects.filter(({ slug }) => slug === project || slug === "camerabuddy"),
      });
    });
    await page.goto("/");
    await expect(page.locator(".home-review .card")).toHaveCount(fixtures.length);
    const card = (slug: string) => page.locator(`.home-review a[href="/${project}/${slug}"]`);
    for (const slug of ["camera-field-guide", "pairing-prototype"]) {
      const image = card(slug).locator(".cover img");
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    }
    const fallback = card("review-notes").locator(".cover-text");
    await expect(fallback).toBeVisible();
    await expect(fallback.locator(".cover-title")).toHaveText("Review notes");
    await expect(fallback.locator(".cover-summary")).toContainText("What we learned");
    await expect(card("review-notes").locator("img")).toHaveCount(0);
    expect(await overflowsSideways(page)).toBe(false);
    await page.screenshot({
      path: join(repo, `docs/mocks/shots/24-home-covers-${width}.png`),
      animations: "disabled",
      scale: "css",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    for (const id of published) {
      await request.post(`/api/artifacts/${id}/archive`, { headers: { Origin: BASE_URL } });
    }
  }
});
