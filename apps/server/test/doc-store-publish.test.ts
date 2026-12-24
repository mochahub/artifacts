import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  ARTIFACT_TYPES,
  Artifact,
  type ArtifactHome,
  Home,
  LibraryPage,
  PublishResult,
} from "@artifacts/schema";
import { and, eq } from "drizzle-orm";
import { artifacts, frames, pages, versions } from "../src/db/schema.ts";
import {
  claim,
  contentFor,
  mcp,
  OWNER,
  orgToken,
  signIn,
  startTestServer,
  type TestServer,
} from "./helpers.ts";
import { file, makePerson, publish } from "./publish-helper.ts";

describe("doc-store publishing", () => {
  let t: TestServer;
  let owner: Awaited<ReturnType<typeof claim>>;
  const draft = {
    project: "store",
    slug: "field-notes",
    title: "Field notes",
    summary: "The field notes.",
    html: '<html><head><link rel="stylesheet" href="assets/site.css"></head><body>Field notes</body></html>',
  };
  const origin = {
    harness: "codex",
    t3: { environmentId: "desk", threadId: "source", title: "Field notes" },
  };
  const api = (path: string) => t.api(path, { bearer: owner.token });
  const detail = async (slug: string, project = "store") =>
    Artifact.parse(await (await api(`/api/artifacts/by-slug/${project}/${slug}`)).json());

  async function call(name: string, args: object, bearer = owner.token) {
    const response = await mcp(t, bearer, "tools/call", { name, arguments: args });
    expect(response.status).toBe(200);
    const { result } = (await response.json()) as {
      result: { isError?: boolean; content: { text: string }[] };
    };
    return { isError: Boolean(result.isError), text: result.content.at(-1)?.text ?? "" };
  }
  async function data(name: string, args: object): Promise<unknown> {
    const result = await call(name, args);
    if (result.isError) throw new Error(result.text);
    return JSON.parse(result.text);
  }
  const asset = (path: string, bytes: Buffer) => ({
    path,
    base64: bytes.toString("base64"),
    contentType: "text/css",
  });

  beforeAll(async () => {
    t = await startTestServer();
    owner = await claim(t);
  });
  afterAll(async () => t?.stop());

  test("publishes a typed HTML page and its attachments, with a title cover", async () => {
    const css = Buffer.from("body { color: navy }");
    expect(
      PublishResult.parse(
        await data("artifacts_publish_page", {
          ...draft,
          type: "design",
          origin,
          files: [asset("assets/site.css", css)],
        }),
      ).uploaded.files,
    ).toBe(3);
    const card = await detail(draft.slug);
    expect(card).toMatchObject({
      type: "design",
      properties: {},
      folderId: null,
      cover: { title: draft.title },
    });
    expect(card.pages).toMatchObject([{ kind: "prototype" }]);
    const [version] = await t.server.db.select().from(versions).where(eq(versions.artifactId, card.id));
    if (!version) throw new Error("Expected a version");
    expect(version.origin).toEqual(origin);
    const [page] = await t.server.db.select().from(pages).where(eq(pages.versionId, version.id));
    expect(page?.meta.livePath).toBe("index.html");
    expect(await t.server.db.select().from(frames).where(eq(frames.versionId, version.id))).toEqual([]);
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    const live = await contentFor(t, card.id, { cookie });
    const html = await live.fetch("index.html");
    expect(html.status).toBe(200);
    expect(html.headers.get("content-security-policy")).toContain("sandbox");
    expect(await html.text()).toContain("<body>Field notes</body>");
    const style = await live.fetch("assets/site.css", { headers: { "Sec-Fetch-Dest": "style" } });
    expect(style.status).toBe(200);
    expect(await style.text()).toBe(css.toString());
    const [row] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, card.id));
    expect(row?.home).toMatchObject({ ...origin.t3, setBy: "publish" });
  });

  test("an organization token's publish names no person's thread; a CLI token's does", async () => {
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    const ci = (await orgToken(t, cookie, { scopes: ["read", "publish", "org"] })).token;
    const homeAfter = async (bearer: string, slug: string) => {
      const prepared = await t.api("/api/publish/prepare", {
        method: "POST",
        bearer,
        json: { project: "store", slug, title: "Homed", files: [], origin },
      });
      expect(prepared.status).toBe(200);
      const { uploadId } = (await prepared.json()) as { uploadId: string };
      const committed = await t.api("/api/publish/commit", {
        method: "POST",
        bearer,
        json: { uploadId, origin, files: {}, pages: [], frames: [], blocks: [] },
      });
      expect(committed.status).toBe(200);
      const [row] = await t.server.db
        .select({ home: artifacts.home })
        .from(artifacts)
        .where(eq(artifacts.id, (await detail(slug)).id));
      return row?.home ?? null;
    };
    expect(await homeAfter(ci, "homed-by-ci")).toBeNull();
    expect(await homeAfter(owner.token, "homed-by-cli")).toMatchObject({ ...origin.t3, setBy: "publish" });
  });

  test("refuses traversal and oversized bundles, and accepts the full decoded byte limit", async () => {
    const bytes = Buffer.alloc(5 * 1024 * 1024, 97);
    for (const [files, error] of [
      [[asset("../outside.css", Buffer.from("x"))], "path in the bundle"],
      [[asset("large.css", bytes), asset("extra.css", Buffer.from("x"))], "5 MB"],
    ] as const) {
      const result = await call("artifacts_publish_page", { ...draft, slug: "limit", files });
      expect(result.isError).toBe(true);
      expect(result.text).toContain(error);
    }
    expect((await api("/api/artifacts/by-slug/store/limit")).status).toBe(404);
    expect(
      PublishResult.parse(
        await data("artifacts_publish_page", {
          ...draft,
          slug: "limit",
          files: [asset("large.css", bytes)],
        }),
      ).version,
    ).toBe(1);
    const reviewer = (await makePerson(t, owner.orgId, "reviewer")).token;
    const denied = await call("artifacts_publish_page", { ...draft, slug: "reviewer" }, reviewer);
    expect(denied.isError).toBe(true);
    expect((await api("/api/artifacts/by-slug/store/reviewer")).status).toBe(404);
  });

  test("publish_page refuses to replace a backend or multiple bundled files", async () => {
    const withBackend = { ...draft, slug: "prototype-backend" };
    await data("artifacts_publish_page", withBackend);
    const { id } = await detail(withBackend.slug);
    await t.server.db
      .update(versions)
      .set({ backendHash: "existing-backend" })
      .where(eq(versions.artifactId, id));
    const backend = await call("artifacts_publish_page", withBackend);
    expect(backend.isError).toBe(true);
    expect(backend.text).toContain("backend");

    const withFiles = { ...draft, slug: "prototype-bundle" };
    await data("artifacts_publish_page", {
      ...withFiles,
      files: [asset("one.css", Buffer.from("one")), asset("two.css", Buffer.from("two"))],
    });
    const bundle = await call("artifacts_publish_page", withFiles);
    expect(bundle.isError).toBe(true);
    expect(bundle.text).toContain("bundled files");
    expect((await detail(withBackend.slug)).latestVersion).toBe(1);
    expect((await detail(withFiles.slug)).latestVersion).toBe(1);
  });

  test("preserves the type and delivery destination while recording each publish's origin", async () => {
    await data("artifacts_publish_page", { ...draft, slug: "home", type: "slides", origin });
    const { id } = await detail("home");
    const chosen = { threadId: "chosen", environmentId: "laptop", setAt: t.clock.now().toISOString() };
    for (const setBy of ["start", "publish", "person", "router"] as const) {
      const home: ArtifactHome = { ...chosen, setBy };
      await t.server.db.update(artifacts).set({ home }).where(eq(artifacts.id, id));
      const result = PublishResult.parse(
        await data("artifacts_publish_page", {
          ...draft,
          slug: "home",
          origin,
        }),
      );
      const [row] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, id));
      const [version] = await t.server.db
        .select()
        .from(versions)
        .where(and(eq(versions.artifactId, id), eq(versions.n, result.version)));
      expect(row?.type).toBe("slides");
      expect(version?.origin).toEqual(origin);
      expect(row?.home).toEqual(home);
    }
    await t.server.db.update(artifacts).set({ home: null }).where(eq(artifacts.id, id));
    await data("artifacts_publish_page", { ...draft, slug: "home", origin });
    const [row] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, id));
    expect(row?.home).toBeNull();
  });

  test("accepts CLI commit provenance and classifies an old-style first publish", async () => {
    const legacy = await publish(t, owner.token, { project: "store", slug: "legacy" });
    expect(legacy.status).toBe(200);
    expect((await detail("legacy")).type).toBe("docs");
    const manifest = file("artifact.json", JSON.stringify({ type: "slides" }), "application/json");
    const typed = await publish(t, owner.token, { project: "store", slug: "legacy", extra: [manifest] });
    expect(typed.status).toBe(200);
    expect((await detail("legacy")).type).toBe("slides");
    const omitted = await publish(t, owner.token, { project: "store", slug: "legacy" });
    expect(omitted.status).toBe(200);
    expect((await detail("legacy")).type).toBe("slides");
    const response = await t.api("/api/publish/prepare", {
      bearer: owner.token,
      method: "POST",
      json: { project: "store", slug: "prepared", title: "Prepared", files: [] },
    });
    const { uploadId } = (await response.json()) as { uploadId: string };
    const committed = await t.api("/api/publish/commit", {
      bearer: owner.token,
      method: "POST",
      json: { uploadId, type: "data", origin, files: {}, pages: [], frames: [], blocks: [] },
    });
    expect(committed.status).toBe(200);
    const card = await detail("prepared");
    expect(card.type).toBe("data");
    const [version] = await t.server.db.select().from(versions).where(eq(versions.artifactId, card.id));
    expect(version?.origin).toEqual(origin);
  });

  test("an article nested too deeply is refused quickly and stores nothing", async () => {
    const start = performance.now();
    const result = await call("artifacts_publish_article", {
      project: "store",
      slug: "nested",
      title: "Nested",
      summary: "Nested",
      markdown: `${">".repeat(16_384)} a`,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("nests");
    expect(performance.now() - start).toBeLessThan(1000);
    expect((await api("/api/artifacts/by-slug/store/nested")).status).toBe(404);
  });

  test("supports structured origin on articles and packed MCP publishes", async () => {
    await data("artifacts_publish_article", {
      project: "store",
      slug: "article",
      title: "Article",
      summary: "An article",
      markdown: "# Article\n\nText.",
      type: "sheets",
      origin,
    });
    const payload = file(
      "payload.json",
      JSON.stringify({ declared: [], files: {}, pages: [], frames: [], blocks: [] }),
      "application/json",
    );
    await t.server.bucket.put(`blobs/${payload.sha256}`, Buffer.from(payload.body), {
      contentType: payload.type,
    });
    const { uploadId } = (await data("artifacts_publish_prepare", {
      project: "store",
      slug: "packed",
      title: "Packed",
      type: "design",
      payload: { sha256: payload.sha256, size: payload.size },
    })) as { uploadId: string };
    await data("artifacts_publish_commit", { uploadId, payload: payload.sha256, origin });
    for (const [slug, type] of [
      ["article", "sheets"],
      ["packed", "design"],
    ] as const) {
      const card = await detail(slug);
      expect(card.type).toBe(type);
      const [version] = await t.server.db.select().from(versions).where(eq(versions.artifactId, card.id));
      expect(version?.origin).toEqual(origin);
    }
  });

  test("filters project, home and search cards by their stored type", async () => {
    await data("artifacts_publish_page", { ...draft, slug: "atlas", title: "Atlas Design", type: "design" });
    await data("artifacts_publish_page", { ...draft, slug: "atlas-plain", title: "Atlas Plain" });
    const { id } = await detail("atlas");
    await t.api(`/api/artifacts/${id}/seen`, { bearer: owner.token, method: "POST", json: { version: 1 } });
    expect(
      Home.parse(await (await api("/api/home?type=design")).json()).recent.map((card) => card.slug),
    ).toContain("atlas");
    expect(Home.parse(await (await api("/api/home?type=untyped")).json()).recent).toEqual([]);
    const { artifacts: cards } = (await (await api("/api/projects/store/artifacts?type=untyped")).json()) as {
      artifacts: Artifact[];
    };
    expect(cards.map(({ slug }) => slug)).toContain("atlas-plain");
    expect(cards.every(({ type }) => type === null)).toBe(true);
    const found = (await (await api("/api/search?q=atlas&type=design")).json()) as {
      artifacts: { slug: string }[];
    };
    expect(found.artifacts.map(({ slug }) => slug)).toEqual(["atlas"]);
    for (const result of [
      await (await api("/api/library/search?q=atlas&type=untyped")).json(),
      await (await api("/api/library/projects/store?type=untyped")).json(),
      await data("artifacts_search", { query: "atlas", type: "untyped" }),
      await data("artifacts_list", { path: "store", type: "untyped" }),
    ]) {
      const { cards } = LibraryPage.parse(result);
      expect(cards.map(({ slug }) => slug)).toContain("atlas-plain");
      expect(cards.every(({ type }) => type === null)).toBe(true);
    }
    expect((await api("/api/library/projects/store?type=whiteboard")).status).toBe(200);
  });

  test("lists and reads all six type guides", async () => {
    const response = await mcp(t, owner.token, "resources/list");
    const { result } = (await response.json()) as { result: { resources: { uri: string }[] } };
    for (const type of ARTIFACT_TYPES) {
      const uri = `artifacts://types/${type}`;
      expect(result.resources.map((resource) => resource.uri)).toContain(uri);
      const read = await mcp(t, owner.token, "resources/read", { uri });
      expect(await read.json()).toMatchObject({
        result: { contents: [{ uri, mimeType: "text/markdown", text: expect.any(String) }] },
      });
    }
  });
});
