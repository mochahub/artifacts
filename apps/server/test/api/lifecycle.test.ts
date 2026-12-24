import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ActivityPage, DAY_MS, PURGE_DAYS, Thread, VersionDetail, VersionRow } from "@artifacts/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { RECENT_AUTH_MS } from "../../src/auth/sessions.ts";
import {
  activity,
  artifacts,
  comments,
  pushSubscriptions,
  sessions,
  shareLinks,
  threads,
  tombstones,
  versions,
} from "../../src/db/schema.ts";
import { purgeArtifact } from "../../src/jobs/purge.ts";
import {
  claim,
  code,
  json,
  OPS_SECRET,
  OWNER,
  signIn,
  solidImage,
  startTestServer,
  type TestServer,
} from "../helpers.ts";
import { file, hash, makeAccount, publish, published } from "../publish-helper.ts";

describe("lifecycle", () => {
  let t: TestServer;
  let token: string;
  let cookie: string;
  let orgId: string;
  let personId: string;
  let member: string;
  let memberCookie: string;
  let slugs = 0;

  const fresh = async (visibility: "me" | "org" = "org") => {
    slugs += 1;
    const slug = `art-${slugs}`;
    const { id } = await published(t, token, { slug, visibility, frameHash: hash(slug) });
    return { id, slug };
  };
  const threadsOf = async (id: string) =>
    z.array(Thread).parse(await json(await t.api(`/api/artifacts/${id}/threads`, { bearer: token })));
  const versionsOf = async (id: string) =>
    z.array(VersionRow).parse(await json(await t.api(`/api/artifacts/${id}/versions`, { bearer: token })));
  const post = (path: string, auth: { cookie?: string; bearer?: string } = { cookie }, json?: unknown) =>
    t.api(path, { method: "POST", json, ...auth });
  const job = (name: string) =>
    fetch(`http://127.0.0.1:${t.server.ports.internal}/internal/jobs/${name}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${OPS_SECRET}` },
    });

  beforeAll(async () => {
    t = await startTestServer();
    const made = await claim(t);
    token = made.token;
    personId = made.person.id;
    orgId = made.orgId;
    cookie = await signIn(t, OWNER.email, OWNER.password);
    ({ token: member, cookie: memberCookie } = await makeAccount(t, orgId, "member"));
  });
  afterAll(() => t.stop());

  test("archive: read-only, links work, hidden from lists, undone by unarchive", async () => {
    const row = await fresh();
    expect((await post(`/api/artifacts/${row.id}/archive`, { bearer: member })).status).toBe(403);
    expect((await post(`/api/artifacts/${row.id}/archive`, { bearer: token })).status).toBe(200);
    expect((await t.api(`/api/artifacts/${row.id}`, { bearer: token })).status).toBe(200);
    expect(await code(await publish(t, token, { slug: row.slug }))).toBe("read_only");
    const home = (await (await t.api("/api/home", { bearer: token })).json()) as {
      waiting: { id: string }[];
    };
    expect(home.waiting.map((card) => card.id)).not.toContain(row.id);
    const archived = (await (
      await t.api("/api/projects/camerabuddy/artifacts?status=archived", { bearer: token })
    ).json()) as { artifacts: { id: string }[] };
    expect(archived.artifacts.map((card) => card.id)).toContain(row.id);
    expect((await post(`/api/artifacts/${row.id}/unarchive`, { bearer: token })).status).toBe(200);
    expect((await publish(t, token, { slug: row.slug })).status).toBe(200);
  });

  test("through the app, only pictures come out, as downloads (?via=app)", async () => {
    // A publisher chooses each file's type, so a page of theirs must never be served from this origin.
    const page = file("page.html", "<script src=/x.js></script>", "text/html");
    // Its own render, since the test overwrites it in the bucket and every default publish shares one.
    const frameHash = hash(Bun.randomUUIDv7());
    const { id, renderHash: render } = await published(t, token, {
      slug: "via-app",
      frameHash,
      extra: [page],
    });
    const read = (blob: string) =>
      t.api(`/api/artifacts/${id}/r/${blob}?via=app`, { cookie, redirect: "manual" });
    expect((await read(page.sha256)).status).toBe(302);

    const image = await read(render);
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/webp");
    expect(image.headers.get("content-disposition")).toBe("attachment");
    expect(image.headers.get("x-content-type-options")).toBe("nosniff");

    // A picture whose stored type says otherwise goes by the redirect too.
    await t.server.bucket.put(`blobs/${render}`, "<script>1</script>", { contentType: "text/html" });
    expect((await read(render)).status).toBe(302);

    // A picture of any image type still comes through for the service worker, which can't follow the
    // redirect; an SVG is safe here because it's an attachment, which a browser downloads rather than runs.
    await t.server.bucket.put(`blobs/${render}`, "<svg/>", { contentType: "image/svg+xml" });
    const svg = await read(render);
    expect(svg.status).toBe(200);
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");
    expect(svg.headers.get("content-disposition")).toBe("attachment");
  });

  test("delete: links stop, the slug stays taken, and an agent can undo it", async () => {
    const row = await fresh("me");
    const { url } = (await (
      await post(`/api/artifacts/${row.id}/links`, { bearer: token }, { permission: "view" })
    ).json()) as { url: string };
    const deleted = await post(`/api/artifacts/${row.id}/delete`, { bearer: token });
    expect(deleted.status).toBe(200);
    const { purgeAfter } = (await deleted.json()) as { purgeAfter: string };
    expect(new Date(purgeAfter).getTime() - t.clock.now().getTime()).toBe(PURGE_DAYS * DAY_MS);

    // 410 for those who could see it, saying nothing of who deleted it; 404 for everyone else.
    const gone = await t.api(`/api/artifacts/${row.id}`, { bearer: token });
    expect(gone.status).toBe(410);
    expect(JSON.stringify(await gone.json())).not.toContain(OWNER.name);
    expect((await t.api(`/api/artifacts/by-slug/camerabuddy/${row.slug}`, { bearer: token })).status).toBe(
      410,
    );
    expect((await t.api(`/api/artifacts/${row.id}`, { bearer: member })).status).toBe(404);
    expect((await t.api(`/api/artifacts/by-slug/camerabuddy/${row.slug}`, { bearer: member })).status).toBe(
      404,
    );
    expect((await t.api(`/api/s/${url.split("/s/")[1]}`)).status).toBe(410);
    // Publishing to the slug again: its publisher hears who deleted it; someone who never saw it can't tell.
    const again = await publish(t, token, { slug: row.slug });
    expect(again.status).toBe(409);
    expect(await json(again)).toMatchObject({
      error: { code: "slug_deleted", details: { deletedBy: OWNER.name } },
    });
    expect(await code(await publish(t, member, { slug: row.slug }))).toBe("conflict");
    expect((await post(`/api/artifacts/${row.id}/archive`, { bearer: token })).status).toBe(404);

    const list = (await (await t.api("/api/deleted", { bearer: token })).json()) as {
      artifact: { id: string };
    }[];
    expect(list.map((entry) => entry.artifact.id)).toContain(row.id);
    const theirs = (await (await t.api("/api/deleted", { bearer: member })).json()) as unknown[];
    expect(theirs).toEqual([]);

    expect((await post(`/api/artifacts/${row.id}/undelete`, { bearer: member })).status).toBe(404);
    expect((await post(`/api/artifacts/${row.id}/undelete`, { bearer: token })).status).toBe(200);
    expect((await t.api(`/api/artifacts/${row.id}`, { bearer: token })).status).toBe(200);
    expect((await t.api(`/api/s/${url.split("/s/")[1]}`)).status).toBe(200);
    expect((await post(`/api/artifacts/${row.id}/undelete`, { bearer: token })).status).toBe(409);
  });

  test("organization deleted items require an administrator session", async () => {
    const row = await fresh();
    expect((await post(`/api/artifacts/${row.id}/delete`, { bearer: token })).status).toBe(200);
    const path = "/api/org/deleted";
    const admin = await makeAccount(t, orgId, "admin");
    expect((await t.api(path)).status).toBe(401);
    expect((await t.api(path, { cookie: memberCookie })).status).toBe(403);
    expect((await t.api(path, { bearer: token })).status).toBe(403);
    for (const auth of [cookie, admin.cookie]) {
      const response = await t.api(path, { cookie: auth });
      expect(response.status).toBe(200);
      expect(await json(response)).toContainEqual(
        expect.objectContaining({
          kind: "artifact",
          artifact: expect.objectContaining({ id: row.id }),
        }),
      );
    }
    expect((await post(`/api/artifacts/${row.id}/undelete`, { bearer: token })).status).toBe(200);
  });

  test("purge: a person with a recent sign-in, only from Recently deleted, and it frees the slug", async () => {
    const row = await fresh();
    const made = await t.api(`/api/artifacts/${row.id}/threads`, {
      method: "POST",
      bearer: token,
      json: { pageKey: "plan", anchor: null, body: "Hi", version: 1 },
    });
    const thread = (await made.json()) as { id: string };
    await t.server.bucket.put(`data/${row.id}/shared/votes`, "{}");
    await post(`/api/artifacts/${row.id}/links`, { bearer: token }, { permission: "view" });

    expect(await code(await t.api(`/api/artifacts/${row.id}`, { method: "DELETE", cookie }))).toBe(
      "conflict",
    );
    await post(`/api/artifacts/${row.id}/delete`, { bearer: token });
    expect((await t.api(`/api/artifacts/${row.id}`, { method: "DELETE", bearer: token })).status).toBe(404);
    t.clock.advance(RECENT_AUTH_MS + 1);
    expect(await code(await t.api(`/api/artifacts/${row.id}`, { method: "DELETE", cookie }))).toBe(
      "recent_auth_required",
    );
    cookie = await signIn(t, OWNER.email, OWNER.password);
    expect((await t.api(`/api/artifacts/${row.id}`, { method: "DELETE", cookie })).status).toBe(200);
    expect((await t.api(`/api/artifacts/${row.id}`, { bearer: token })).status).toBe(404);

    // A purge promises the rows are gone, not hidden, which no route can tell apart.
    const db = t.server.db;
    expect(await db.select().from(artifacts).where(eq(artifacts.id, row.id))).toEqual([]);
    expect(await db.select().from(versions).where(eq(versions.artifactId, row.id))).toEqual([]);
    expect(await db.select().from(threads).where(eq(threads.id, thread.id))).toEqual([]);
    expect(await db.select().from(comments).where(eq(comments.threadId, thread.id))).toEqual([]);
    expect(await db.select().from(shareLinks).where(eq(shareLinks.artifactId, row.id))).toEqual([]);
    expect(await db.select().from(activity).where(eq(activity.artifactId, row.id))).toEqual([]);
    const lines = await db.select().from(tombstones).where(eq(tombstones.slug, row.slug));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "artifact", title: "Roadmap" });
    expect(await t.server.bucket.head(`data/${row.id}/shared/votes`)).toBeNull();
    expect((await publish(t, token, { slug: row.slug })).status).toBe(200);
  });

  test("the purge job takes only what's past its 30 days", async () => {
    const old = await fresh();
    await post(`/api/artifacts/${old.id}/delete`, { bearer: token });
    t.clock.advance(15 * 24 * 3600_000);
    const recent = await fresh();
    await post(`/api/artifacts/${recent.id}/delete`, { bearer: token });
    t.clock.advance(16 * 24 * 3600_000);
    expect((await job("purge")).status).toBe(200);
    expect((await t.api(`/api/artifacts/${old.id}`, { bearer: token })).status).toBe(404);
    expect((await t.api(`/api/artifacts/${recent.id}`, { bearer: token })).status).toBe(410);
    await post(`/api/artifacts/${recent.id}/undelete`, { bearer: token });
    cookie = await signIn(t, OWNER.email, OWNER.password);
  });

  test("a single version: not the latest, threads move on, and it can come back", async () => {
    const row = await fresh();
    await publish(t, token, { slug: row.slug, frameHash: hash("v2") });
    await publish(t, token, { slug: row.slug, frameHash: hash("v3") });
    const made = await t.api(`/api/artifacts/${row.id}/threads`, {
      method: "POST",
      bearer: token,
      json: {
        pageKey: "mocks",
        anchor: { type: "frame", frameKey: "live-view", x: 0.5, y: 0.5 },
        body: "Hi",
        version: 2,
      },
    });
    const thread = (await made.json()) as { id: string };

    expect((await post(`/api/artifacts/${row.id}/versions/3/delete`, { bearer: token })).status).toBe(409);
    expect((await post(`/api/artifacts/${row.id}/versions/2/delete`, { bearer: token })).status).toBe(200);
    const moved = (await threadsOf(row.id)).find((entry) => entry.id === thread.id);
    expect(moved?.createdVersion).toBe(3); // It was made on v2.
    expect((await t.api(`/api/artifacts/${row.id}/versions/2`, { bearer: token })).status).toBe(404);
    expect((await versionsOf(row.id)).map((v) => v.n)).toEqual([3, 1]);
    // The reader compares v3 with v1 now: the version before it that isn't deleted.
    const detail = (await (await t.api(`/api/artifacts/${row.id}/versions/3`, { bearer: token })).json()) as {
      previous: number | null;
    };
    expect(detail.previous).toBe(1);

    expect((await post(`/api/artifacts/${row.id}/versions/2/undelete`, { bearer: token })).status).toBe(200);
    await post(`/api/artifacts/${row.id}/versions/2/delete`, { bearer: token });
    expect(
      (await t.api(`/api/artifacts/${row.id}/versions/2`, { method: "DELETE", bearer: token })).status,
    ).toBe(403);
    expect((await t.api(`/api/artifacts/${row.id}/versions/2`, { method: "DELETE", cookie })).status).toBe(
      200,
    );
    expect((await t.api(`/api/artifacts/${row.id}/versions/1`, { method: "DELETE", cookie })).status).toBe(
      409,
    );

    // Numbers are never reused.
    const next = (await (await publish(t, token, { slug: row.slug, frameHash: hash("v4") })).json()) as {
      version: number;
    };
    expect(next.version).toBe(4);
  });

  test("purging a removed version takes its crops and quotes with it", async () => {
    const png = await solidImage(786, 1704, "#20232a");
    const row = await fresh();
    await publish(t, token, { slug: row.slug, frameHash: hash(`crop-${row.slug}`), renderBytes: png });
    await publish(t, token, { slug: row.slug, frameHash: hash(`next-${row.slug}`) });
    const threadOn = async (anchor: unknown, pageKey: string) =>
      (await (
        await t.api(`/api/artifacts/${row.id}/threads`, {
          method: "POST",
          bearer: token,
          json: { pageKey, anchor, body: "A secret", version: 2 },
        })
      ).json()) as { id: string; crop: string | null };
    const pin = await threadOn({ type: "frame", frameKey: "live-view", x: 0.5, y: 0.5 }, "mocks");
    const quote = await threadOn(
      { type: "text", blockKey: "intro/p1", quote: { exact: "Hello", prefix: "", suffix: "" } },
      "plan",
    );
    // Selected text on a free-form page keeps its spot, but not the words.
    const dom = await threadOn(
      {
        type: "dom",
        path: "body>p",
        x: 0.1,
        y: 0.2,
        quote: { exact: "Hello", prefix: "pre ", suffix: " post" },
      },
      "plan",
    );
    expect(pin.crop).not.toBeNull();
    await post(`/api/artifacts/${row.id}/versions/2/delete`, { bearer: token });
    expect((await threadsOf(row.id)).find((entry) => entry.id === quote.id)).toMatchObject({
      createdVersion: 3,
      anchorState: "moved_version",
    });

    // A publish in between must not lose track of them.
    await publish(t, token, { slug: row.slug, frameHash: hash(`again-${row.slug}`) });
    expect((await t.api(`/api/artifacts/${row.id}/versions/2`, { method: "DELETE", cookie })).status).toBe(
      200,
    );
    const after = await threadsOf(row.id);
    expect(after.find((entry) => entry.id === pin.id)?.crop).toBeNull();
    expect(await t.server.bucket.head(`crops/${pin.id}.webp`)).toBeNull();
    expect(after.find((entry) => entry.id === quote.id)?.anchor).toEqual({
      type: "block",
      blockKey: "intro/p1",
    });
    expect(after.find((entry) => entry.id === dom.id)?.anchor).toEqual({
      type: "dom",
      path: "body>p",
      x: 0.1,
      y: 0.2,
    });
  });

  test("purging a version scrubs threads that moved off it, even after later removals", async () => {
    const png = await solidImage(786, 1704, "#20232a");
    const row = await fresh();
    await publish(t, token, { slug: row.slug, frameHash: hash(`chain-${row.slug}`), renderBytes: png });
    await publish(t, token, { slug: row.slug, frameHash: hash(`chain2-${row.slug}`) });
    await publish(t, token, { slug: row.slug, frameHash: hash(`chain3-${row.slug}`) });
    const threadOn = async (anchor: unknown, pageKey: string) =>
      (await (
        await t.api(`/api/artifacts/${row.id}/threads`, {
          method: "POST",
          bearer: token,
          json: { pageKey, anchor, body: "A secret", version: 2 },
        })
      ).json()) as { id: string; crop: string | null };
    const pin = await threadOn({ type: "frame", frameKey: "live-view", x: 0.5, y: 0.5 }, "mocks");
    const quote = await threadOn(
      { type: "text", blockKey: "intro/p1", quote: { exact: "Hello", prefix: "", suffix: "" } },
      "plan",
    );
    expect(pin.crop).not.toBeNull();
    // Both move to v3, then to v4; v3 comes back, and v2 is purged.
    expect((await post(`/api/artifacts/${row.id}/versions/2/delete`, { bearer: token })).status).toBe(200);
    expect((await post(`/api/artifacts/${row.id}/versions/3/delete`, { bearer: token })).status).toBe(200);
    expect((await post(`/api/artifacts/${row.id}/versions/3/undelete`, { bearer: token })).status).toBe(200);
    const fresh_ = await signIn(t, OWNER.email, OWNER.password);
    expect(
      (await t.api(`/api/artifacts/${row.id}/versions/2`, { method: "DELETE", cookie: fresh_ })).status,
    ).toBe(200);
    const after = await threadsOf(row.id);
    expect(after.find((entry) => entry.id === pin.id)?.crop).toBeNull();
    expect(await t.server.bucket.head(`crops/${pin.id}.webp`)).toBeNull();
    expect(after.find((entry) => entry.id === quote.id)?.anchor).toEqual({
      type: "block",
      blockKey: "intro/p1",
    });
  });

  test("a deleted artifact's history stays in Activity", async () => {
    const row = await fresh();
    await post(`/api/artifacts/${row.id}/delete`, { bearer: token });
    const { items } = (await (await t.api("/api/activity", { bearer: token })).json()) as {
      items: { kind: string; artifact: { slug: string } | null }[];
    };
    expect(items.some((item) => item.kind === "deleted" && item.artifact?.slug === row.slug)).toBe(true);
    await post(`/api/artifacts/${row.id}/undelete`, { bearer: token });
  });

  test("a purge that lost a race with a restore does nothing", async () => {
    const row = await fresh();
    await post(`/api/artifacts/${row.id}/delete`, { bearer: token });
    // The row as the purge job read it, before the restore: a race window no route can open.
    const [stale] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, row.id));
    await post(`/api/artifacts/${row.id}/undelete`, { bearer: token });
    expect(await purgeArtifact(t.server.deps, stale as typeof artifacts.$inferSelect, null)).toBe(false);
    expect((await t.api(`/api/artifacts/${row.id}`, { bearer: token })).status).toBe(200);
  });

  test("the daily purge leaves what was restored and deleted again since it chose it", async () => {
    const row = await fresh();
    await post(`/api/artifacts/${row.id}/delete`, { bearer: token });
    // The job chose this one when its 30 days were up; then it came back, and went again.
    const [first] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, row.id));
    const chosen = { ...(first as typeof artifacts.$inferSelect), purgeAfter: new Date(0) };
    await post(`/api/artifacts/${row.id}/undelete`, { bearer: token });
    await post(`/api/artifacts/${row.id}/delete`, { bearer: token });
    expect(await purgeArtifact(t.server.deps, chosen, null)).toBe(false);
    expect((await t.api(`/api/artifacts/${row.id}`, { bearer: token })).status).toBe(410);
    // A person's purge doesn't wait for the 30 days.
    expect(await purgeArtifact(t.server.deps, chosen, personId)).toBe(true);
  });

  test("agents' lifecycle actions are marked as theirs", async () => {
    const row = await fresh();
    await t.api(`/api/artifacts/${row.id}/archive`, {
      method: "POST",
      bearer: token,
      headers: { "Artifacts-Agent": "Claude Code" },
    });
    const { items } = (await (await t.api("/api/activity?filter=agents", { bearer: token })).json()) as {
      items: { kind: string; actor: string }[];
    };
    expect(items.find((item) => item.kind === "archived")?.actor).toBe("Zahin's Claude Code");
  });

  test("restore publishes a copy, which re-anchors threads", async () => {
    const row = await fresh();
    await publish(t, token, { slug: row.slug, frameHash: hash("changed") });
    const made = await t.api(`/api/artifacts/${row.id}/threads`, {
      method: "POST",
      bearer: token,
      json: {
        pageKey: "mocks",
        anchor: { type: "frame", frameKey: "live-view", x: 0.5, y: 0.5 },
        body: "Hi",
        version: 2,
      },
    });
    const thread = (await made.json()) as { id: string };
    expect((await post(`/api/artifacts/${row.id}/versions/1/restore`, { bearer: member })).status).toBe(403);
    const restored = await post(`/api/artifacts/${row.id}/versions/1/restore`, { bearer: token });
    expect(await restored.json()).toEqual({ n: 3 });
    expect((await versionsOf(row.id)).find((v) => v.n === 3)).toMatchObject({
      restoredFrom: 1,
      message: "Restored v1",
    });
    const [v1, v3] = await Promise.all(
      [1, 3].map(async (n) =>
        VersionDetail.parse(
          await json(await t.api(`/api/artifacts/${row.id}/versions/${n}`, { bearer: token })),
        ),
      ),
    );
    const framesOf = (detail: VersionDetail | undefined) =>
      detail?.pages
        .flatMap((page) => (page.kind === "canvas" ? page.frames : []))
        .map((frame) => frame.contentHash);
    expect(framesOf(v3)).toEqual(framesOf(v1));
    expect(framesOf(v3)).toHaveLength(1);
    expect((await threadsOf(row.id)).find((entry) => entry.id === thread.id)?.anchorState).toBe("updated");
    const compare = await t.api(`/api/artifacts/${row.id}/compare?from=2&to=3`, { bearer: token });
    expect(((await compare.json()) as { frames: { changed: string[] } }).frames.changed).toEqual([
      "mocks/live-view",
    ]);
    expect((await t.api(`/api/artifacts/${row.id}/compare?from=2&to=9`, { bearer: token })).status).toBe(404);
  });

  test("naming a version", async () => {
    const row = await fresh();
    const name = (json: unknown, bearer = token) =>
      t.api(`/api/artifacts/${row.id}/versions/1`, { method: "PATCH", bearer, json });
    expect((await name({ name: "Real photos" })).status).toBe(200);
    expect((await name({ name: "x" }, member)).status).toBe(403);
    expect((await name({ name: 5 })).status).toBe(400);
    expect((await versionsOf(row.id))[0]?.name).toBe("Real photos");
  });

  test("activity: filters, and never shows a private artifact to someone else", async () => {
    const secret = await fresh("me");
    await post(`/api/artifacts/${secret.id}/archive`, { cookie });
    const mine = ActivityPage.parse(await (await t.api("/api/activity", { cookie })).json());
    expect(
      mine.items.find((item) => item.kind === "archived" && item.artifact?.slug === secret.slug),
    ).toMatchObject({ agent: null, you: true });
    const theirs = (await (await t.api("/api/activity", { bearer: member })).json()) as {
      items: { artifact: { slug: string } | null }[];
    };
    expect(theirs.items.some((item) => item.artifact?.slug === secret.slug)).toBe(false);
    const agents = (await (await t.api("/api/activity?filter=agents", { bearer: token })).json()) as {
      items: { agent: string | null }[];
    };
    expect(agents.items.length).toBeGreaterThan(0);
    expect(agents.items.every((item) => item.agent !== null)).toBe(true);
    const people_ = (await (await t.api("/api/activity?filter=people", { bearer: token })).json()) as {
      items: unknown[];
    };
    expect(people_.items.length).toBeGreaterThan(0);
    expect((await t.api("/api/activity")).status).toBe(401);
  });

  test("expire clears ended sessions, and the pushes that belonged to them", async () => {
    const now = t.clock.now();
    const session = async (name: string, expiresAt: Date) => {
      const sessionId = Bun.randomUUIDv7();
      await t.server.db.insert(sessions).values({
        id: sessionId,
        orgId,
        tokenHash: name,
        personId,
        domain: "viewer.test",
        authAt: now,
        lastSeenAt: now,
        expiresAt,
      });
      await t.server.db.insert(pushSubscriptions).values({
        id: Bun.randomUUIDv7(),
        orgId,
        personId,
        sessionId,
        endpoint: `https://fcm.googleapis.com/${name}`,
        keys: { p256dh: "x", auth: "x" },
      });
    };
    await session("ended", new Date(now.getTime() - 1000));
    await session("current", new Date(now.getTime() + 3600_000));
    expect((await job("expire")).status).toBe(200);
    const left = await t.server.db.select().from(pushSubscriptions);
    expect(left.map((row) => row.endpoint)).toEqual(["https://fcm.googleapis.com/current"]);
    const names = (await t.server.db.select().from(sessions)).map((row) => row.tokenHash);
    expect(names).toContain("current");
    expect(names).not.toContain("ended");
  });
});

// Its own server: GC compares bucket timestamps with the clock, so the clock can't have been moved yet.
describe("garbage collection", () => {
  let t: TestServer;
  let token: string;
  let owner: Awaited<ReturnType<typeof claim>>;
  const gc = async () => {
    const response = await fetch(`http://127.0.0.1:${t.server.ports.internal}/internal/jobs/gc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${OPS_SECRET}` },
    });
    return ((await response.json()) as { result: { deleted: number } }).result;
  };

  beforeAll(async () => {
    t = await startTestServer();
    owner = await claim(t);
    token = owner.token;
  });
  afterAll(() => t.stop());

  test("keeps what's used, what's young, and what a removed version needs; deletes the rest", async () => {
    const unique = Bun.randomUUIDv7();
    // A file and a render only v1 has, so only the removed version keeps them.
    const only = file("only-v1.txt", `only in v1 ${unique}`, "text/plain");
    const first = await published(t, token, { slug: "keep", frameHash: hash(unique), extra: [only] });
    await published(t, token, { slug: "keep", frameHash: hash(`${unique}2`) });
    const removed = await t.api(`/api/artifacts/${first.id}/versions/1/delete`, {
      method: "POST",
      bearer: token,
    });
    expect(removed.status).toBe(200);

    const orphan = file("orphan.bin", `orphan ${unique}`);
    await t.server.bucket.put(`blobs/${orphan.sha256}`, orphan.body);

    await gc();
    expect(await t.server.bucket.head(`blobs/${orphan.sha256}`)).not.toBeNull();

    t.clock.advance(25 * 3600_000);
    expect((await gc()).deleted).toBeGreaterThan(0);
    expect(await t.server.bucket.head(`blobs/${orphan.sha256}`)).toBeNull();
    for (const hashed of [only.sha256, first.renderHash]) {
      expect(await t.server.bucket.head(`blobs/${hashed}`)).not.toBeNull();
    }

    // The sweep: what a failed purge left in the bucket, with nothing in Postgres pointing at it.
    const ghost = Bun.randomUUIDv7();
    await t.server.bucket.put(`data/${ghost}/shared/x`, "{}");
    await t.server.bucket.put(`crops/${ghost}.webp`, "x");
    t.clock.advance(25 * 3600_000);
    await gc();
    expect(await t.server.bucket.head(`data/${ghost}/shared/x`)).toBeNull();
    expect(await t.server.bucket.head(`crops/${ghost}.webp`)).toBeNull();
  });

  test("a brand's fonts stay after the sample that brought them is purged", async () => {
    const unique = Bun.randomUUIDv7();
    const fonts = ["Applied", "Proposed"].map((family) => ({
      family,
      file: file(`fonts/${family}.woff2`, `${family} ${unique}`, "font/woff2"),
    }));
    const sample = await published(t, token, { slug: "sample", extra: fonts.map(({ file }) => file) });
    const propose = (family: string, hash: string) =>
      t.api("/api/brand/proposals", {
        method: "POST",
        bearer: token,
        json: {
          project: "camerabuddy",
          slug: "sample",
          brand: {
            name: family,
            theme: { font: family },
            fonts: [{ family, weight: "400", style: "normal", format: "woff2", hash }],
          },
        },
      });
    const ids = [];
    for (const { family, file } of fonts) {
      ids.push(((await (await propose(family, file.sha256)).json()) as { id: string }).id);
    }
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    const applied = await t.api(`/api/brand/proposals/${ids[0]}/apply`, { method: "POST", cookie });
    expect(applied.status).toBe(200);

    await t.api(`/api/artifacts/${sample.id}/delete`, { method: "POST", cookie });
    expect((await t.api(`/api/artifacts/${sample.id}`, { method: "DELETE", cookie })).status).toBe(200);
    t.clock.advance(25 * 3600_000);
    await gc();
    for (const { file } of fonts) expect(await t.server.bucket.head(`blobs/${file.sha256}`)).not.toBeNull();
  });

  test("the sweep removes a crop no thread points at, even when its thread is still there", async () => {
    // What purging a version leaves if the bucket failed after the thread's crop_key was cleared.
    const { id } = await published(t, token, { slug: "crops", frameHash: hash("crops") });
    const make = async (pointed: boolean) => {
      const threadId = Bun.randomUUIDv7();
      const key = `crops/${threadId}.webp`;
      await t.server.db.insert(threads).values({
        id: threadId,
        orgId: owner.orgId,
        artifactId: id,
        n: pointed ? 101 : 100,
        pageKey: "mocks",
        createdVersion: 1,
        authorName: "x",
        authorPersonId: owner.person.id,
        cropKey: pointed ? key : null,
      });
      await t.server.bucket.put(key, "x");
      return key;
    };
    const forgotten = await make(false);
    const kept = await make(true);
    t.clock.advance(25 * 3600_000);
    await gc();
    expect(await t.server.bucket.head(forgotten)).toBeNull();
    expect(await t.server.bucket.head(kept)).not.toBeNull();
  });
});
