import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Home, ProjectRow, VersionRow } from "@artifacts/schema";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { artifactAccess, artifacts, threads, versions as versionRows } from "../../src/db/schema.ts";
import { changes, hashesOf } from "../../src/versions/diff.ts";
import { claim, json, OWNER, orgToken, signIn, startTestServer, type TestServer } from "../helpers.ts";
import { hash, makeAccount, published } from "../publish-helper.ts";

type Account = Awaited<ReturnType<typeof makeAccount>>;
type Thread = typeof threads.$inferSelect;
type Auth = { cookie?: string; bearer?: string };

/** What the lists answer for each kind of caller, and that a longer list doesn't take more queries. */
describe("lists", () => {
  let t: TestServer;
  let owner: Auth & { cookie: string };
  let token: string;
  let member: Account;
  let designer: Account;
  let reviewer: Account;
  let outside: Account;
  let everything: Auth;
  let named: Auth;
  let roadmap: string;
  let queries: string[] = [];

  const get = async <T>(schema: z.ZodType<T>, path: string, auth: Auth) =>
    schema.parse(await json(await t.api(path, auth)));
  const home = (auth: Auth, query = "") => get(Home, `/api/home${query}`, auth);
  const projects = (auth: Auth, query = "") => get(z.array(ProjectRow), `/api/projects${query}`, auth);
  const versions = (id: string) => get(z.array(VersionRow), `/api/artifacts/${id}/versions`, owner);
  const send = async (method: string, path: string, auth: Auth, body: unknown = {}) => {
    const response = await t.api(path, { method, json: body, ...auth });
    if (!response.ok) throw new Error(`${path} ${response.status}: ${await response.text()}`);
    return json(response);
  };
  /** Publishes a second later than whatever came before, so the order is never a tie. */
  const put = async (bearer: string, project: string, slug: string, options: object = {}) => {
    t.clock.advance(1000);
    return (await published(t, bearer, { project, slug, title: slug, ...options })).id;
  };
  const comment = (id: string, auth: Auth, body: string) => {
    t.clock.advance(1000);
    const thread = { pageKey: "mocks", anchor: null, body, version: 1 };
    return send("POST", `/api/artifacts/${id}/threads`, auth, thread) as Promise<{ id: string }>;
  };
  const reply = (thread: { id: string }, auth: Auth, more: object = {}) => {
    t.clock.advance(1000);
    return send("POST", `/api/threads/${thread.id}/comments`, auth, { body: "Yes", ...more });
  };
  const seen = (id: string, auth: Auth, version: number) => {
    t.clock.advance(1000);
    return send("POST", `/api/artifacts/${id}/seen`, auth, { version });
  };

  beforeAll(async () => {
    t = await startTestServer({}, { onQuery: (query) => queries.push(query) });
    const made = await claim(t);
    token = made.token;
    owner = { cookie: await signIn(t, OWNER.email, OWNER.password) };
    member = await makeAccount(t, made.orgId, "member");
    designer = await makeAccount(t, made.orgId, "member");
    reviewer = await makeAccount(t, made.orgId, "reviewer");
    outside = await makeAccount(t, made.orgId, "outside");
    const { team } = (await send("POST", "/api/teams", owner, { name: "Design" })) as {
      team: { id: string };
    };
    await send("PUT", `/api/teams/design/members/${designer.id}`, owner);

    // Open to everyone: reviewed, private, archived, deleted, and never published.
    roadmap = await put(token, "open", "roadmap", { summary: "Where we go." });
    await put(token, "open", "roadmap", { summary: "Where we go.", frameHash: hash("two") });
    await put(token, "open", "private", { visibility: "me" });
    const old = await put(token, "open", "old");
    await comment(old, owner, "Still open");
    await send("POST", `/api/artifacts/${old}/archive`, owner);
    const gone = await put(token, "open", "gone");
    await comment(gone, owner, "Still open");
    await send("POST", `/api/artifacts/${gone}/delete`, owner);
    // Being made by an agent (15): nothing is published yet, whatever anyone has said about it.
    const [row] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, roadmap));
    if (!row) throw new Error("no roadmap");
    const draft = Bun.randomUUIDv7();
    t.clock.advance(1000);
    const now = t.clock.now();
    const begun = { slug: "draft", title: "draft", latestVersion: 0, publisherId: member.id };
    await t.server.db
      .insert(artifacts)
      .values({ ...row, id: draft, ...begun, createdAt: now, updatedAt: now });
    const { orgId, id: _, ...said } = (await t.server.db.select().from(threads).limit(1))[0] as Thread;
    await t.server.db.insert(threads).values({ ...said, orgId, id: Bun.randomUUIDv7(), artifactId: draft });

    // The member's comment, answered before they looked, and by a person and an agent after.
    const thread = await comment(roadmap, { cookie: member.cookie }, "Why?");
    await reply(thread, owner);
    await seen(roadmap, { cookie: member.cookie }, 2);
    await reply(thread, owner);
    await reply(thread, { bearer: member.token }, { agent: "Codex" });
    await reply(thread, { cookie: member.cookie });
    // Seen and decided: nothing waits for the reviewer, and the designer's approval is out of date.
    await seen(roadmap, { cookie: reviewer.cookie }, 2);

    // Restricted: a team's, and a wiki of each audience.
    const vault = await put(token, "vault", "plan");
    await send("PUT", `/api/projects/vault/access/team:${team.id}`, owner, { permission: "view" });
    await send("PATCH", "/api/projects/vault/access", owner, { restricted: true });
    await comment(vault, owner, "One");
    await comment(vault, owner, "Two");
    await t.server.db.insert(artifactAccess).values({
      artifactId: vault,
      personId: outside.id,
      orgId: made.orgId,
      permission: "comment",
      grantedBy: made.person.id,
    });
    await send("POST", "/api/wikis", owner, { slug: "handbook", name: "Handbook" });
    await send("POST", "/api/wikis", owner, { slug: "studio", name: "A studio", team: "design" });
    await send(
      "POST",
      "/api/wikis",
      { cookie: member.cookie },
      { slug: "diary", name: "Diary", onlyMe: true },
    );
    const wiki = { role: "page" as const, sources: [] };
    await put(token, "handbook", "welcome", { wiki, summary: "Start here." });
    await put(token, "studio", "colours", { wiki, summary: "Our colours." });
    // Granted, with nothing in it that the member can see.
    await put(token, "empty", "hidden", { visibility: "me" });
    await send("PATCH", "/api/projects/empty/access", owner, { restricted: true });
    await send("PUT", `/api/projects/empty/access/person:${member.id}`, owner, { permission: "publish" });

    everything = { bearer: (await orgToken(t, owner.cookie, { name: "open" })).token };
    const vaultId = (await projects(owner)).find((row) => row.slug === "vault")?.id as string;
    named = { bearer: (await orgToken(t, owner.cookie, { name: "vault", projectIds: [vaultId] })).token };
  });
  afterAll(() => t.stop());

  const session = (who: Account): Auth => ({ cookie: who.cookie });
  /** A card as the test reads it: its place, its status, and open, replies and changed frames. */
  const brief = (cards: Home["waiting"]) =>
    cards.map(({ project, slug, status, counts }) => {
      const { open, repliesToYou, changedFrames } = counts;
      return `${project}/${slug} ${status.kind} ${open} ${repliesToYou} ${changedFrames}`;
    });

  test("Home shows each caller what they can see, newest first, with nothing archived or deleted", async () => {
    const hidden = "empty/hidden waiting 0 0 0";
    const colours = "studio/colours waiting 0 0 0";
    const welcome = "handbook/welcome waiting 0 0 0";
    const plan = "vault/plan waiting 2 0 0";
    const mine = "open/private waiting 0 0 0";
    const open = (kind: string, replies = 0) => `open/roadmap ${kind} 1 ${replies} 1`;

    const admin = await home(owner);
    expect(brief(admin.waiting)).toEqual([hidden, colours, welcome, plan, mine, open("waiting")]);
    expect(admin.recent).toEqual([]);
    expect(admin.frontPage).toEqual(admin.waiting);

    // Their own work in progress shows to its maker only, and leads what they had open.
    const draft = "open/draft not_reviewed 0 0 0";
    const theirs = await home(session(member));
    expect(brief(theirs.waiting)).toEqual([welcome, open("waiting", 2)]);
    expect(brief(theirs.recent)).toEqual([draft, open("waiting", 2)]);
    expect(brief(theirs.frontPage ?? [])).toEqual([welcome, draft, open("waiting", 2)]);

    const teammate = await home(session(designer));
    expect(brief(teammate.waiting)).toEqual([colours, welcome, plan, open("waiting")]);
    expect(teammate.frontPage).toEqual(teammate.waiting);

    const reader = await home(session(reviewer));
    expect(brief(reader.waiting)).toEqual([welcome]);
    expect(brief(reader.recent)).toEqual([open("not_reviewed")]);
    expect(brief(reader.frontPage ?? [])).toEqual([welcome, open("not_reviewed")]);

    expect(brief((await home(session(outside))).waiting)).toEqual([plan]);
    expect(brief((await home(everything)).waiting)).toEqual([welcome, open("waiting")]);
    expect(brief((await home(named)).waiting)).toEqual([plan]);
    expect(await home(owner, "?type=slides")).toEqual({ waiting: [], recent: [], frontPage: [] });

    const place = admin.waiting.find((card) => card.slug === "colours");
    expect([place?.project, place?.projectName]).toEqual(["studio", "A studio"]);
    expect(theirs.recent[0]).toMatchObject({ slug: "draft", projectName: "open" });
    expect(admin.waiting.at(-1)).toMatchObject({
      id: roadmap,
      cover: { renderHash: hash(`render-${hash("two")}`), w: 393, h: 852 },
      summary: "Where we go.",
      pageCount: 2,
      latestVersion: 2,
      publishedBy: OWNER.name,
      archivedAt: null,
    });
  });

  test("projects show each caller their own counts and audience, in the order asked for", async () => {
    const brief = (rows: z.infer<typeof ProjectRow>[]) =>
      rows.map(({ slug, restricted, kind, artifactCount, openCount, audience }) =>
        [slug, restricted && "restricted", kind, artifactCount, openCount, audience?.label]
          .filter((part) => part !== false && part !== undefined)
          .join(" "),
      );
    const empty = (n: number) => `empty restricted project ${n} 0`;
    const studio = "studio restricted wiki 1 0 Design team";
    const handbook = "handbook wiki 1 0 Everyone in Mochahub";
    const vault = "vault restricted project 1 2";
    const diary = "diary restricted wiki 0 0 Only you";

    const all = await projects(owner);
    // The archived page's comment and the deleted one's don't count, nor what's said about a draft.
    expect(brief(all)).toEqual([empty(1), studio, handbook, vault, "open project 3 1"]);
    expect(brief(await projects(session(member)))).toEqual([empty(0), handbook, "open project 2 1", diary]);
    expect(brief(await projects(session(designer)))).toEqual([studio, handbook, vault, "open project 2 1"]);
    expect(brief(await projects(session(reviewer)))).toEqual([handbook, "open project 2 1"]);
    expect(brief(await projects(session(outside)))).toEqual([vault]);
    expect(brief(await projects(everything))).toEqual([handbook, "open project 2 1"]);
    expect(brief(await projects(named))).toEqual([vault]);

    const names = async (query: string) => (await projects(owner, query)).map((row) => row.slug);
    expect(await names("?sort=name")).toEqual(["studio", "empty", "handbook", "open", "vault"]);
    expect(await names("?team=design")).toEqual(["studio", "vault"]);
    expect(await names("?q=AN")).toEqual(["handbook"]);
    expect(await names("?type=slides")).toEqual([]);
    expect(all[1]?.audience).toEqual({
      kind: "team",
      label: "Design team",
      teams: [{ slug: "design", name: "Design" }],
    });
    // Older clients read this from every wiki row, and it says who may add to a project.
    const raw = await json<{ slug: string; personal?: boolean; canPublish: boolean }[]>(
      await t.api("/api/projects", session(member)),
    );
    expect(raw.map(({ slug, personal, canPublish }) => [slug, personal, canPublish])).toEqual([
      ["empty", undefined, true],
      ["handbook", false, true],
      ["open", undefined, true],
      ["diary", true, true],
    ]);
  });

  test("versions count what changed since the live one before, however it changed", async () => {
    const two = [
      { key: "a", text: "One" },
      { key: "b", text: "Two" },
    ];
    const steps = [
      { blocks: two },
      {
        blocks: [
          { key: "a", text: "Changed" },
          { key: "c", text: "New" },
        ],
      }, // One of each: 3.
      { blocks: two, frameKey: "renamed" },
      { blocks: two, frameKey: "renamed", frameHash: hash("again") },
      { blocks: two, frameKey: "renamed", frameHash: hash("again") },
    ];
    let id = "";
    for (const step of steps) id = await put(token, "history", "long", step);
    const counts = async () =>
      (await versions(id)).map(({ n, changes }) => [n, changes.frames, changes.blocks]);
    expect(await counts()).toEqual([
      [5, 0, 0],
      [4, 1, 0],
      [3, 2, 3],
      [2, 0, 3],
      [1, 0, 0],
    ]);
    // Without version 2, version 3 is compared with version 1.
    await send("POST", `/api/artifacts/${id}/versions/2/delete`, owner);
    await send("POST", `/api/artifacts/${id}/decisions`, owner, { version: 4, kind: "changes_requested" });
    t.clock.advance(1000);
    await send("POST", `/api/artifacts/${id}/decisions`, owner, { version: 4, kind: "approved" });
    expect(await counts()).toEqual([
      [5, 0, 0],
      [4, 1, 0],
      [3, 2, 0],
      [1, 0, 0],
    ]);
    const list = await versions(id);
    expect(list.map((row) => row.decision)).toEqual([undefined, "approved", undefined, undefined]);
    // The count agrees with what the compare page would show.
    const [three, one] = await Promise.all(
      [3, 1].map(async (n) => {
        const where = and(eq(versionRows.artifactId, id), eq(versionRows.n, n));
        const [row] = await t.server.db.select({ id: versionRows.id }).from(versionRows).where(where);
        return hashesOf(t.server.db, row?.id as string);
      }),
    );
    if (!three || !one) throw new Error("no versions");
    const { added, removed, changed } = changes(one.frames, three.frames);
    expect(added.length + removed.length + changed.length).toBe(2);
  });

  test("a longer list takes no more queries", async () => {
    const cost = async (path: string) => {
      queries = [];
      expect((await t.api(path, owner)).status).toBe(200);
      return queries.length;
    };
    const lists = ["/api/home", "/api/projects", `/api/artifacts/${roadmap}/versions`];
    const before = [];
    for (const path of lists) before.push(await cost(path));
    const kinds = { wiki: { role: "page" as const, sources: [] } };
    for (let i = 0; i < 8; i++) {
      await send("POST", "/api/wikis", owner, { slug: `more-${i}`, name: `More ${i}` });
      await put(token, `more-${i}`, "page", kinds);
      await put(token, `plain-${i}`, "page");
      await put(token, "open", "roadmap", { frameHash: hash(`more ${i}`) });
    }
    const after = [];
    for (const path of lists) after.push(await cost(path));
    expect(after).toEqual(before);
  });

  test("Home builds cards for what it shows, and keeps old work that still waits", async () => {
    const slugs = Array.from({ length: 25 }, (_, i) => `seen-${i}`);
    for (const slug of slugs) await seen(await put(token, "busy", slug), owner, 1);
    const waits = brief((await home(owner)).waiting);
    // Older than the newest 20, and never opened.
    expect(waits).toContain("vault/plan waiting 2 0 0");
    const page = (await home(owner)).frontPage?.map((card) => card.slug);
    expect(page).toEqual(slugs.slice(5).reverse());
    // Two versions of each card at most, though many more are visible and already seen.
    const { waiting, frontPage = [], recent } = await home(owner);
    const cards = new Set([...waiting, ...frontPage, ...recent].map((card) => card.id)).size;
    queries = [];
    await home(owner);
    const [framesOf = ""] = queries.filter((query) => query.includes('from "frames"'));
    const asked = framesOf.match(/\$\d+/g)?.length ?? 0;
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThanOrEqual(2 * cards);
    for (const { id } of waiting) await seen(id, owner, 99);
    queries = [];
    expect((await home(owner)).waiting).toEqual([]);
    const later = queries.find((query) => query.includes('from "frames"'))?.match(/\$\d+/g)?.length ?? 0;
    expect(later).toBeLessThan(asked);
  });
});
