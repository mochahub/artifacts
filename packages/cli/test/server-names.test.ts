import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cli, sandbox } from "./run.ts";

/**
 * Names in a server's answers become file names on the user's disk. Export and wiki export keep every file they
 * write inside the folder the user chose, whatever the server answers.
 */
const NOW = "2026-11-07T10:00:00.000Z";
const ID = "6f1c7c9e-3a52-4d4e-9d0a-2b7d6c5a1e10";

const wikiPage = (slug: string) => ({
  slug,
  title: slug,
  summary: "About",
  tags: [],
  role: "page",
  untrusted: false,
  sources: [],
  origin: null,
  version: 1,
  updatedAt: NOW,
  publishedBy: "Sam",
  agent: null,
  backlinks: 0,
  open: 0,
});
const card = (project: string, slug: string) => ({
  project,
  slug,
  title: slug,
  summary: "About",
  tags: [],
  status: "not_reviewed",
  outcome: { decision: null, decisionVersion: null, openComments: 0, archived: false },
  latestVersion: 1,
  updatedAt: NOW,
  match: null,
});
const artifact = {
  id: ID,
  project: "p",
  slug: "s",
  title: "s",
  cover: { title: "x" },
  pageCount: 1,
  latestVersion: 1,
  status: { kind: "not_reviewed" },
  counts: { open: 0, repliesToYou: 0, changedFrames: 0 },
  publishedBy: "Sam",
  agent: null,
  publishedAt: NOW,
  archivedAt: null,
  visibility: "org",
  publisherId: ID,
  hasBackend: false,
  pages: [],
  decision: null,
  permissions: { comment: true, manage: true, share: true, delete: true, purge: true },
};
/** Each project's cards and the version numbers its history answers. */
const NOISY = "Plan\u001b]0;x\u0007\u001b[2K\rDone\u009b31m\u007f";
const projects: Record<string, { slugs: string[]; versions: unknown[]; card?: object }> = {
  noisy: { slugs: ["plan"], versions: [1], card: { title: NOISY, summary: NOISY } },
  fine: { slugs: ["plan"], versions: [1] },
  outside: { slugs: ["../beside"], versions: [1] },
  climbing: { slugs: ["plan"], versions: ["1/../../x"] },
};
let project = "fine";

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const wiki = /^\/api\/wikis\/(brain|team)$/.exec(path)?.[1];
    if (wiki)
      return Response.json({
        project: {
          slug: "brain",
          name: "Brain",
          audience: { kind: "org", label: "Everyone" },
          guidance: { edits: "suggestion", text: "" },
          canPublish: true,
          canShare: true,
        },
        rules: null,
        pages: (wiki === "brain"
          ? ["../x", "a/b", "..", "good"]
          : ["agents", "claude", "gemini", "good"]
        ).map(wikiPage),
        sources: [],
        log: [],
        garden: [],
      });
    const listed = /^\/api\/library\/projects\/([a-z]+)$/.exec(path)?.[1];
    if (listed && projects[listed]) {
      project = listed;
      return Response.json({
        cards: projects[listed].slugs.map((slug) => ({ ...card(listed, slug), ...projects[listed]?.card })),
        nextCursor: null,
      });
    }
    if (path.startsWith("/api/artifacts/by-slug/")) return Response.json(artifact);
    if (path === `/api/artifacts/${ID}/versions`)
      return Response.json((projects[project]?.versions ?? []).map((n) => ({ n })));
    if (path === `/api/artifacts/${ID}/threads` || path === `/api/artifacts/${ID}/decisions`)
      return Response.json([]);
    if (path === `/api/artifacts/${ID}/export.md`)
      return new Response("---\ntitle: page\n---\nText.\n", { headers: { "Content-Type": "text/markdown" } });
    if (path.startsWith("/api/library/projects/") && path.endsWith("/bundle"))
      return Response.json({
        project: "p",
        slug: "s",
        version: 1,
        manifest: { pages: [{ key: "doc", kind: "article", src: "doc.md" }] },
        rebuilt: false,
        files: [],
      });
    return new Response("no", { status: 404 });
  },
});
afterAll(() => server.stop(true));

const box = sandbox();
const env = { ...box.env, ARTIFACTS_URL: `http://127.0.0.1:${server.port}`, ARTIFACTS_TOKEN: "art_test" };
/** A folder to export into, inside a parent of its own so anything written beside it shows. */
const target = () => {
  const parent = mkdtempSync(join(tmpdir(), "artifacts-names-"));
  return { parent, dir: join(parent, "out") };
};

test("export writes a real slug and version inside the chosen folder", async () => {
  const { parent, dir } = target();
  const result = await cli(["export", "fine", "--dir", dir, "--json"], env);
  expect(result.code).toBe(0);
  expect(existsSync(join(dir, "plan/card.json"))).toBe(true);
  expect(existsSync(join(dir, "plan/versions.json"))).toBe(true);
  expect(readdirSync(parent)).toEqual(["out"]);
});

test("export stops on a slug that isn't one and writes nothing outside the chosen folder", async () => {
  const { parent, dir } = target();
  const result = await cli(["export", "outside", "--dir", dir], env);
  expect(result.code).toBe(1);
  expect(readdirSync(parent).filter((name) => name !== "out")).toEqual([]);
});

test("export stops on a version number that isn't one and writes nothing outside the chosen folder", async () => {
  const { parent, dir } = target();
  const result = await cli(["export", "climbing", "--dir", dir], env);
  expect(result.code).toBe(1);
  expect(readdirSync(parent).filter((name) => name !== "out")).toEqual([]);
  expect(existsSync(join(dir, "plan"))).toBe(false);
});

test("wiki export leaves out pages whose slug isn't one, and still writes the rest", async () => {
  const { parent, dir } = target();
  const result = await cli(["wiki", "export", "brain", dir, "--json"], env);
  expect(result.code).toBe(0);
  const summary = JSON.parse(result.stdout);
  expect(summary.pages).toBe(1);
  expect(summary.skipped.map((item: { slug: string }) => item.slug)).toEqual(["../x", "a/b", ".."]);
  expect(readdirSync(parent)).toEqual(["out"]);
  expect(readdirSync(dir)).toEqual(["good.md"]);
});

test("wiki export writes a page whose name agents act on under a name they don't, and says so", async () => {
  const { dir } = target();
  const result = await cli(["wiki", "export", "team", dir, "--json"], env);
  expect(result.code).toBe(0);
  const summary = JSON.parse(result.stdout);
  expect(summary.pages).toBe(4);
  expect(summary.left).toEqual(["agents.md", "claude.md", "gemini.md"]);
  expect(readdirSync(dir).sort()).toEqual(["agents.page.md", "claude.page.md", "gemini.page.md", "good.md"]);
});

test("plain output shows no control characters from the server, and --json keeps the text as sent", async () => {
  const plain = await cli(["list", "noisy"], env);
  expect(plain.code).toBe(0);
  expect(plain.stdout).toContain("Plan");
  expect(plain.stdout.replace(/[\n\t]/g, "")).not.toMatch(/\p{Cc}/u);
  const json = await cli(["list", "noisy", "--json"], env);
  expect(JSON.parse(json.stdout).cards[0].title).toBe(NOISY);
});
