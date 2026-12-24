import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { CLI_SCOPES, MANIFEST, PublishPrepared } from "@artifacts/schema";
import { eq } from "drizzle-orm";
import { putValue } from "../src/data/store.ts";
import { findOrg } from "../src/db/index.ts";
import { artifacts, editDocs, projects, tokens } from "../src/db/schema.ts";
import { claim, mcp, OWNER, signIn, startTestServer, type TestServer } from "./helpers.ts";
import { file, hash, published } from "./publish-helper.ts";

/**
 * Every write on a server with one database connection. A transaction that asks the pool for a second one
 * can't finish there, and at ten connections it stops the whole server once ten do it together.
 */
describe("one connection is enough", () => {
  let t: TestServer;
  let token: string;
  let owner: string;

  /** Fails, rather than waiting for the runner's timeout, when the server never answers. */
  const answered = async (response: Promise<Response>) => {
    const body = await Promise.race([
      response.then(async (r) => ({ status: r.status, body: await r.json() })),
      Bun.sleep(5000).then(() => ({ status: "no answer", body: null })),
    ]);
    expect(body).toMatchObject({ status: 200 });
    return body.body as Record<string, unknown>;
  };
  const idOf = async (slug: string) => {
    const [row] = await t.server.db
      .select({ id: artifacts.id })
      .from(artifacts)
      .where(eq(artifacts.slug, slug));
    return row?.id as string;
  };
  const maintain = (id: string) =>
    answered(
      t.api(`/api/artifacts/${id}/doc/maintained`, {
        method: "PUT",
        cookie: owner,
        json: { agentMaintained: true },
      }),
    );
  const article = (slug: string, markdown: string, wiki: object = {}) =>
    answered(
      mcp(t, token, "tools/call", {
        name: "artifacts_publish_article",
        arguments: { project: "brain", slug, title: slug, summary: "A page.", markdown, ...wiki },
      }),
    );
  const edit = (id: string, ops: object[]) =>
    answered(
      t.api(`/api/artifacts/${id}/doc/ops`, {
        method: "POST",
        bearer: token,
        json: { ops, checkpoint: true },
      }),
    );

  beforeAll(async () => {
    t = await startTestServer({}, { pool: 1 });
    ({ token } = await claim(t));
    owner = await signIn(t, OWNER.email, OWNER.password);
    await t.server.db.update(tokens).set({ scopes: [...CLI_SCOPES] });
    await t.api("/api/wikis", { method: "POST", bearer: token, json: { slug: "brain", name: "Brain" } });
  });
  afterAll(() => t.stop());

  test("a first publish into an existing project", async () => {
    await published(t, token, { slug: "first" });
    expect((await published(t, token, { slug: "second" })).version).toBe(1);
  });

  test("an article edit, its sources and its checkpoint, before and after the draft is retired", async () => {
    await article("notes", "# Notes\n\nRead.\n", { role: "source" });
    await article("pricing", "# Pricing\n\nOne.\n");
    const id = await idOf("pricing");
    await maintain(id);
    const insert = { op: "insert", after: null, markdown: "Two." };
    const first = await edit(id, [insert, { op: "meta", sources: ["notes"] }]);
    expect(first).toMatchObject({ version: 2, results: [{ outcome: "applied" }, { outcome: "applied" }] });
    // A publish retires the draft, so the next edit seeds it again inside its own transaction.
    await article("pricing", "# Pricing\n\nThree.\n");
    expect(await edit(id, [insert])).toMatchObject({ version: 4 });
  });

  test("a board's creation, edit, checkpoint and republish", async () => {
    const made = await answered(
      t.api("/api/boards", {
        method: "POST",
        bearer: token,
        json: { project: "brain", slug: "plan", title: "Plan", summary: "A board." },
      }),
    );
    expect(made).toMatchObject({ version: 1 });
    const id = await idOf("plan");
    await maintain(id);
    await answered(t.api(`/api/artifacts/${id}/board/objects?draft=1`, { bearer: token }));
    const note = {
      kind: "sticky",
      pose: { x: 0, y: 0, w: 200, h: 200, angle: 0 },
      parent: null,
      label: "",
      style: { fill: "#fff2a8", stroke: "#242424", strokeWidth: 2, opacity: 1, fontSize: 20, align: "left" },
      text: "Ship it",
    };
    const request = { epoch: 1, requestId: Bun.randomUUIDv7(), bases: {}, checkpoint: true };
    const ops = [
      { op: "add", ref: "$a", object: note },
      { op: "meta", sources: ["notes"] },
    ];
    const edited = await answered(
      t.api(`/api/artifacts/${id}/board/ops`, { method: "POST", bearer: token, json: { ...request, ops } }),
    );
    expect(edited).toMatchObject({ outcome: "applied", version: 2 });

    const manifest = file(
      MANIFEST,
      JSON.stringify({ title: "Plan", pages: [{ id: "board", kind: "canvas", boards: [{ id: "main" }] }] }),
      "application/json",
    );
    const render = file("__renders/a.webp", "render-a", "image/webp");
    const files = [manifest, render];
    const prepared = PublishPrepared.parse(
      await answered(
        t.api("/api/publish/prepare", {
          method: "POST",
          bearer: token,
          json: { project: "brain", slug: "plan", title: "Plan", files: files.map(({ body: _, ...f }) => f) },
        }),
      ),
    );
    for (const missing of prepared.missing) {
      const body = files.find((f) => f.sha256 === missing.sha256)?.body;
      await fetch(missing.url, { method: "PUT", headers: missing.headers, body });
    }
    const frame = {
      pageKey: "board",
      boardKey: "main",
      frameKey: "home",
      title: "Home",
      device: "iphone",
      x: 0,
      y: 0,
      w: 393,
      h: 852,
      contentHash: hash("home"),
      renders: { "1x": render.sha256, "2x": render.sha256, "3x": render.sha256, thumb: render.sha256 },
      livePath: null,
    };
    const republished = await answered(
      t.api("/api/publish/commit", {
        method: "POST",
        bearer: token,
        json: {
          uploadId: prepared.uploadId,
          summary: "A board.",
          wiki: { role: "page", sources: [] },
          files: { [MANIFEST]: { hash: manifest.sha256, size: manifest.size, type: manifest.type } },
          pages: [
            { key: "board", kind: "canvas", title: "Plan", group: null, position: 0, meta: { boards: [] } },
          ],
          frames: [frame],
          blocks: [],
        },
      }),
    );
    expect(republished).toMatchObject({ version: 3, board: { placed: ["home"] } });
  });

  test("a strict pool refuses a query made while a transaction holds a connection", async () => {
    const { db } = t.server;
    const nested = db.transaction(async () => void (await db.select().from(projects)));
    await expect(nested).rejects.toMatchObject({ cause: { message: expect.stringContaining("inTx") } });
    // Once it ends, whatever it started may use the pool again.
    await db.transaction((tx) => tx.select().from(editDocs));
    expect((await db.select().from(projects)).length).toBeGreaterThan(0);
  });
});

test("a slow bucket holds up saved data, not every other request", async () => {
  const t = await startTestServer();
  try {
    const { token, orgId } = await claim(t);
    const { id } = await published(t, token);
    let release = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const deps = {
      ...t.server.deps,
      bucket: { head: async () => null, put: () => slow.then(() => ({ etag: "x" })) },
    } as unknown as typeof t.server.deps;
    const limits = (await findOrg(t.server.db))?.settings.limits;
    if (!limits) throw new Error("no org");
    const saves = Array.from({ length: 12 }, (_, i) =>
      putValue(deps, {
        orgId,
        artifactId: id,
        scope: "shared",
        objectKey: `data/${id}/${i}`,
        value: i,
        limits,
      }),
    );
    await Bun.sleep(200);
    const other = t.server.db.select().from(projects);
    const answer = await Promise.race([other, Bun.sleep(3000).then(() => "no answer")]);
    release();
    await Promise.all(saves);
    expect(answer).toHaveLength(1);
  } finally {
    await t.stop();
  }
});
