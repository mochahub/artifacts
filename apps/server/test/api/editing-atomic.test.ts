import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { CLI_SCOPES } from "@artifacts/schema";
import { and, desc, eq } from "drizzle-orm";
import {
  artifacts,
  editDocs,
  editRuns,
  editUpdates,
  projects,
  suggestions,
  threads,
  tokens,
  versions,
} from "../../src/db/schema.ts";
import { checkpointLocked } from "../../src/editing/checkpoint.ts";
import { compact, loadDoc, withDocLock } from "../../src/editing/store.ts";
import { blobKey } from "../../src/layout.ts";
import { claim, json, mcp, OWNER, signIn, startTestServer, type TestServer } from "../helpers.ts";

/** 13: what a page's editors do at the same moment, and what is left when part of it fails. */
describe("edits that land whole or not at all", () => {
  let t: TestServer;
  let token: string;
  let owner: string;

  type Block = { id: string; base: string; markdown: string };
  type Ops = { results: { outcome: string; suggestion: string | null }[]; version: number | null };
  const post = (path: string, auth: { cookie?: string; bearer?: string }, body: object = {}) =>
    t.api(path, { method: "POST", ...auth, json: body });
  const ops = async (id: string, body: object) =>
    json<Ops>(await post(`/api/artifacts/${id}/doc/ops`, { bearer: token }, body));
  const insert = (markdown: string) => ({ op: "insert", after: null, markdown });
  const blocks = async (id: string) =>
    (
      await json<{ blocks: Block[] }>(
        await t.api(`/api/artifacts/${id}/doc/markdown?draft=1`, { cookie: owner }),
      )
    ).blocks;
  const place = async (id: string) => {
    const [row] = await t.server.db
      .select({ row: artifacts, project: projects })
      .from(artifacts)
      .innerJoin(projects, eq(projects.id, artifacts.projectId))
      .where(eq(artifacts.id, id));
    if (!row) throw new Error("no such page");
    return row;
  };
  /** The latest version, with its Markdown. */
  const latest = async (id: string) => {
    const [row] = await t.server.db
      .select()
      .from(versions)
      .where(eq(versions.artifactId, id))
      .orderBy(desc(versions.n))
      .limit(1);
    const hash = Object.entries(row?.files ?? {}).find(([path]) => path.endsWith(".md"))?.[1].hash as string;
    const markdown = new TextDecoder().decode((await t.server.bucket.get(blobKey(hash)))?.body);
    return { n: row?.n, markdown };
  };
  /** A wiki page; one marked agent-maintained takes direct edits. */
  const page = async (slug: string, maintained = false, role = "page") => {
    const response = await mcp(t, token, "tools/call", {
      name: "artifacts_publish_article",
      arguments: {
        project: "brain",
        slug,
        title: slug,
        summary: "A page.",
        role,
        markdown: `# ${slug}\n\nOne.\n\nTwo.\n`,
      },
    });
    expect((await json<{ result: { isError?: boolean } }>(response)).result.isError).toBeFalsy();
    const [row] = await t.server.db.select().from(artifacts).where(eq(artifacts.slug, slug));
    const id = row?.id as string;
    if (maintained)
      await t.api(`/api/artifacts/${id}/doc/maintained`, {
        method: "PUT",
        cookie: owner,
        json: { agentMaintained: true },
      });
    return id;
  };
  const suggestionsOf = (id: string) =>
    t.server.db
      .select()
      .from(suggestions)
      .where(eq(suggestions.artifactId, id))
      .orderBy(suggestions.createdAt, suggestions.id);

  beforeAll(async () => {
    t = await startTestServer();
    ({ token } = await claim(t));
    owner = await signIn(t, OWNER.email, OWNER.password);
    await t.server.db.update(tokens).set({ scopes: [...CLI_SCOPES] });
    await post("/api/wikis", { bearer: token }, { slug: "brain", name: "Brain" });
  });
  afterAll(() => t.stop());

  test("a version doesn't count a suggestion that isn't in it yet", async () => {
    const id = await page("counted", true);
    const target = (await blocks(id)).find((block) => block.markdown.includes("One.")) as Block;
    const thread = await json<{ n: number }>(
      await post(
        `/api/artifacts/${id}/threads`,
        { cookie: owner },
        { pageKey: "doc", anchor: null, body: "Say more.", version: 1 },
      ),
    );
    const replace = { op: "replace", block: target.id, base: target.base, markdown: "One, and more." };
    const filed = await ops(id, { ops: [replace], suggest: true, fixes: [thread.n] });
    expect(filed.results[0]?.outcome).toBe("suggested");
    // The block moves on, so accepting it as it was is refused.
    expect((await ops(id, { ops: [{ ...replace, markdown: "Uno." }] })).results[0]?.outcome).toBe("applied");

    // A checkpoint while someone is accepting it.
    const where = await place(id);
    let accepting: Promise<Response> | undefined;
    const made = await withDocLock(t.server.deps, id, async (lock) => {
      accepting = post(`/api/suggestions/${filed.results[0]?.suggestion}/accept`, { cookie: owner });
      await Bun.sleep(300);
      return checkpointLocked(t.server.deps, lock, where, { kind: "quiet", personId: null, agent: null });
    });
    expect(made).toMatchObject({ version: 2, created: true });
    expect((await accepting)?.status).toBe(409);

    expect((await suggestionsOf(id))[0]).toMatchObject({ status: "open", version: null, decidedBy: null });
    const [after] = await t.server.db.select().from(threads).where(eq(threads.artifactId, id));
    expect(after).toMatchObject({ status: "open", fixedVersion: null });
  });

  test("accepting a suggestion whose block is gone makes it stale", async () => {
    const id = await page("gone", true);
    const target = (await blocks(id)).find((block) => block.markdown.includes("One.")) as Block;
    const op = { block: target.id, base: target.base };
    const filed = await ops(id, { ops: [{ op: "replace", ...op, markdown: "More." }], suggest: true });
    await ops(id, { ops: [{ op: "delete", ...op }] });
    const answer = await post(`/api/suggestions/${filed.results[0]?.suggestion}/accept`, { cookie: owner });
    expect(answer.status).toBe(409);
    expect((await suggestionsOf(id))[0]?.status).toBe("stale");
  });

  const startRun = async (id: string) => {
    const response = await post(`/api/artifacts/${id}/doc/runs`, { bearer: token }, { goal: "Tidy" });
    return (await json<{ id: string }>(response)).id;
  };

  test("a run whose version can't be saved is still there to accept", async () => {
    const id = await page("unsaved");
    const run = await startRun(id);
    await ops(id, { ops: [insert("From the run.")], run });
    const { bucket } = t.server;
    const put = bucket.put.bind(bucket);
    Object.assign(bucket, { put: () => Promise.reject(new Error("the bucket is away")) });
    try {
      expect((await post(`/api/runs/${run}/accept`, { cookie: owner })).status).toBe(500);
    } finally {
      Object.assign(bucket, { put });
    }
    expect((await suggestionsOf(id))[0]).toMatchObject({ status: "open", decidedBy: null });
    const [row] = await t.server.db.select().from(editRuns).where(eq(editRuns.id, run));
    expect(row).toMatchObject({ status: "active", decidedBy: null });
    expect((await blocks(id)).some((block) => block.markdown.includes("From the run."))).toBe(false);

    const accepted = await post(`/api/runs/${run}/accept`, { cookie: owner });
    expect(await json(accepted)).toMatchObject({ status: "accepted", version: 2 });
    expect((await latest(id)).markdown).toContain("From the run.");
    expect((await suggestionsOf(id))[0]).toMatchObject({ status: "accepted", version: 2 });
  });

  test("a run's version has its new title, and skips what no longer applies", async () => {
    const source = await page("source", false, "source");
    const id = await page("mixed");
    const run = await startRun(id);
    const filed = await ops(id, {
      ops: [insert("Kept."), { op: "meta", title: "A better title" }, { op: "meta", sources: ["source"] }],
      run,
    });
    expect(filed.results.map((result) => result.outcome)).toEqual(["suggested", "suggested", "suggested"]);
    expect((await post(`/api/artifacts/${source}/delete`, { cookie: owner })).status).toBe(200);

    const accepted = await post(`/api/runs/${run}/accept`, { cookie: owner });
    expect(await json(accepted)).toMatchObject({ status: "accepted", version: 2 });
    expect((await place(id)).row).toMatchObject({ latestVersion: 2, title: "A better title" });
    expect((await latest(id)).markdown).toContain("Kept.");
    expect((await suggestionsOf(id)).map((row) => row.status)).toEqual(["accepted", "accepted", "open"]);
  });

  test("a draft read while its updates are folded away still has them", async () => {
    const id = await page("folded", true);
    await ops(id, { ops: [insert("Only in an update.")] });
    const { deps, db } = t.server;
    const outside = AsyncLocalStorage.snapshot();
    let folded = 0;
    const fold = () =>
      outside(async () => {
        if (folded++ === 0) await db.transaction((tx) => compact(tx, id));
      });
    /** `real`, with the updates folded between reading the draft's row and reading its updates. */
    const folding = (real: typeof db): typeof db =>
      new Proxy(real, {
        get(target, key) {
          const value = Reflect.get(target, key);
          if (key === "transaction")
            return (fn: (tx: unknown) => unknown, config: object) =>
              target.transaction(async (tx) => fn(folding(tx as unknown as typeof db)), config);
          if (key !== "select") return typeof value === "function" ? value.bind(target) : value;
          return (...fields: Parameters<typeof db.select>) => {
            const query = target.select(...fields);
            return {
              from: (table: typeof editUpdates) => {
                const from = query.from(table);
                if ((table as unknown) !== editUpdates) return from;
                return {
                  where: (when: Parameters<typeof from.where>[0]) => ({
                    orderBy: (order: typeof editUpdates.seq) => ({
                      limit: (n: number) => fold().then(() => from.where(when).orderBy(order).limit(n)),
                    }),
                  }),
                };
              },
            };
          };
        },
      });
    const { ydoc } = await loadDoc({ ...deps, db: folding(db) }, id);
    expect(folded).toBeGreaterThan(0);
    const left = await db.select().from(editUpdates).where(eq(editUpdates.artifactId, id));
    expect(left).toHaveLength(0);
    expect(ydoc.getXmlFragment("doc").toString()).toContain("Only in an update.");
  });

  test("archived pages with unsaved drafts don't hold up the others' quiet checkpoints", async () => {
    const template = await page("archived", true);
    await ops(template, { ops: [insert("Unsaved.")] });
    const waiting = await page("waiting", true);
    await ops(waiting, { ops: [insert("Save me.")] });
    // A sweep's worth of archived drafts, all quiet for longer than the page that is waiting.
    const [row] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, template));
    const [draft] = await t.server.db.select().from(editDocs).where(eq(editDocs.artifactId, template));
    if (!row || !draft) throw new Error("no draft");
    const { search: _search, ...copy } = row as typeof row & { search?: unknown };
    const old = new Date(t.clock.now().getTime() - 3600_000);
    const ids = Array.from({ length: 50 }, () => Bun.randomUUIDv7());
    await t.server.db
      .insert(artifacts)
      .values(ids.map((id, i) => ({ ...copy, id, slug: `archived-${i}`, archivedAt: old })));
    await t.server.db
      .insert(editDocs)
      .values(ids.map((id) => ({ ...draft, artifactId: id, updatedAt: old, dirtySince: old })));

    t.clock.advance(3600_000);
    const { sweepDrafts } = await import("../../src/jobs/editing.ts");
    await sweepDrafts(t.server.deps);
    const [saved] = await t.server.db
      .select()
      .from(versions)
      .where(and(eq(versions.artifactId, waiting), eq(versions.n, 2)));
    expect(saved?.checkpoint).toBe("quiet");
  });
});
