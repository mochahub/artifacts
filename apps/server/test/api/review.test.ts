import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ArtifactReviewStatus, Comment, PublishResult, Thread } from "@artifacts/schema";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { z } from "zod";
import { lockArtifact } from "../../src/db/locks.ts";
import { threads } from "../../src/db/schema.ts";
import {
  claim,
  code as error,
  OWNER,
  signIn,
  solidImage,
  startTestServer,
  type TestServer,
} from "../helpers.ts";
import { makeAccount, makePerson, publish, published } from "../publish-helper.ts";

describe("the review API", () => {
  let t: TestServer;
  let token: string;
  let cookie: string;
  let id: string;
  let reviewer: string;
  let viewerOnly: string;
  let orgId: string;

  const thread = async (overrides: Record<string, unknown> = {}, bearer = token) =>
    t.api(`/api/artifacts/${id}/threads`, {
      method: "POST",
      bearer,
      json: {
        pageKey: "mocks",
        anchor: { type: "frame", frameKey: "live-view", x: 0.5, y: 0.5 },
        body: "Move this up",
        version: 1,
        ...overrides,
      },
    });
  const made = async (overrides?: Record<string, unknown>) =>
    Thread.parse(await (await thread(overrides)).json());
  const reply = (
    threadId: string,
    json: Record<string, unknown>,
    auth: { bearer?: string; cookie?: string },
  ) => t.api(`/api/threads/${threadId}/comments`, { method: "POST", json, ...auth });

  beforeAll(async () => {
    t = await startTestServer();
    const owner = await claim(t);
    token = owner.token;
    orgId = owner.orgId;
    // A real image, so crops can be cut.
    id = (await published(t, token, { renderBytes: await solidImage(786, 1704, "#20232a") })).id;
    cookie = await signIn(t, OWNER.email, OWNER.password);
    reviewer = (await makePerson(t, orgId, "reviewer")).token;
    viewerOnly = (await makePerson(t, orgId, "outside")).token;
  });
  afterAll(() => t.stop());

  test("a thread on a frame gets a number, a crop, and its first comment", async () => {
    const first = await made();
    expect(first).toMatchObject({ n: 1, status: "open", anchorState: "ok", createdVersion: 1 });
    expect(first.comments[0]?.body).toBe("Move this up");
    expect(first.crop).toContain("crops/");
    const crop = await fetch(first.crop as string);
    const { width, height } = await sharp(await crop.arrayBuffer()).metadata();
    expect([width, height]).toEqual([480, 320]);
    const redirect = await t.api(`/api/threads/${first.id}/crop`, { bearer: token, redirect: "manual" });
    expect(redirect.status).toBe(302);
    expect((await made()).n).toBe(2);
  });

  test("article and page-level threads have no crop; bad anchors and versions are refused", async () => {
    const quote = { type: "text", blockKey: "intro/p1", quote: { exact: "Hello", prefix: "", suffix: "" } };
    const text = await made({ pageKey: "plan", anchor: quote });
    expect(text.crop).toBeNull();
    expect((await made({ pageKey: "plan", anchor: null })).anchor).toBeNull();
    expect((await thread({ anchor: { type: "frame", frameKey: "nope", x: 0, y: 0 } })).status).toBe(400);
    expect((await thread({ pageKey: "plan", anchor: { type: "block", blockKey: "no" } })).status).toBe(400);
    expect((await thread({ version: 99 })).status).toBe(400);
    expect((await thread({ anchor: { type: "frame", frameKey: "live-view", x: 2, y: 0 } })).status).toBe(400);
  });

  test("a quote, a page key and a decision's note have a size limit", async () => {
    const quote = (exact: string, prefix = "", suffix = "") => ({
      type: "text",
      blockKey: "intro/p1",
      quote: { exact, prefix, suffix },
    });
    expect((await thread({ pageKey: "plan", anchor: quote("x".repeat(10_001)) })).status).toBe(400);
    expect((await thread({ pageKey: "plan", anchor: quote("Hello", "x".repeat(501)) })).status).toBe(400);
    expect((await thread({ pageKey: "p".repeat(501), anchor: null })).status).toBe(400);
    const decide = await t.api(`/api/artifacts/${id}/decisions`, {
      method: "POST",
      cookie,
      json: { version: 1, kind: "approved", note: "n".repeat(10_001) },
    });
    expect(decide.status).toBe(400);
  });

  test("a version number the database can't hold is a 400, not a 500", async () => {
    const huge = 99_999_999_999;
    expect((await thread({ version: huge })).status).toBe(400);
    for (const path of [
      `/api/artifacts/${id}/threads?version=${huge}`,
      `/api/artifacts/${id}/compare?from=x&to=1`,
      `/api/artifacts/${id}/compare?from=1&to=${huge}`,
      `/api/artifacts/${id}/versions/${huge}`,
      `/api/artifacts/${id}/v/${huge}/article/plan`,
    ]) {
      expect((await t.api(path, { bearer: token })).status).toBe(400);
    }
    const decide = await t.api(`/api/artifacts/${id}/decisions`, {
      method: "POST",
      cookie,
      json: { version: huge, kind: "approved" },
    });
    expect(decide.status).toBe(400);
    expect(await error(decide)).toBe("invalid");
  });

  test("permissions: outsiders see nothing, no caller is refused", async () => {
    expect((await t.api(`/api/artifacts/${id}/threads`)).status).toBe(401);
    expect((await t.api(`/api/artifacts/${id}/threads`, { bearer: viewerOnly })).status).toBe(404);
    expect((await thread({}, viewerOnly)).status).toBe(404);
  });

  test("fixed, then a reply from someone else reopens it", async () => {
    const one = await made();
    const fixed = await reply(
      one.id,
      { body: "Moved it", marksFixed: true, agent: "Claude Code" },
      { bearer: token },
    );
    expect(fixed.status).toBe(200);
    const comment = Comment.parse(await fixed.json());
    expect(comment).toMatchObject({
      agent: "Zahin's Claude Code",
      marksFixed: true,
      author: { name: "Zahin's Claude Code", kind: "agent" },
    });

    const list = z
      .array(Thread)
      .parse(await (await t.api(`/api/artifacts/${id}/threads?status=fixed`, { bearer: token })).json());
    expect(list.find((row) => row.id === one.id)?.fixedVersion).toBe(1);

    expect((await reply(one.id, { body: "Not quite" }, { bearer: reviewer })).status).toBe(200);
    const after = z
      .array(Thread)
      .parse(await (await t.api(`/api/artifacts/${id}/threads?status=open`, { bearer: token })).json());
    expect(after.find((row) => row.id === one.id)?.fixedVersion).toBeNull();
  });

  test("the fixer can add to their own fix without reopening it", async () => {
    const one = await made();
    await reply(one.id, { body: "Done", marksFixed: true, agent: "Claude Code" }, { bearer: token });
    await reply(one.id, { body: "Also checked SE", agent: "Claude Code" }, { bearer: token });
    const status = ArtifactReviewStatus.parse(
      await (await t.api(`/api/artifacts/${id}/status`, { bearer: token })).json(),
    );
    expect(status.fixedAwaiting.map((row) => row.id)).toContain(one.id);
  });

  test("marking fixed needs a CLI token or the publisher", async () => {
    const one = await made();
    expect((await reply(one.id, { body: "Done", marksFixed: true }, { bearer: reviewer })).status).toBe(200);
    expect((await reply(one.id, { body: "Done", marksFixed: true }, { cookie })).status).toBe(200);
    // A member in a browser, who didn't publish it, can't.
    const member = await makeAccount(t, orgId, "member");
    expect((await reply(one.id, { body: "Done", marksFixed: true }, { cookie: member.cookie })).status).toBe(
      403,
    );
  });

  test("only people resolve, never tokens; reopening works", async () => {
    const one = await made();
    expect(
      await error(await t.api(`/api/threads/${one.id}/resolve`, { method: "POST", bearer: token })),
    ).toBe("forbidden");
    const resolved = await t.api(`/api/threads/${one.id}/resolve`, { method: "POST", cookie });
    expect(Thread.parse(await resolved.json()).status).toBe("resolved");
    const open = await t.api(`/api/threads/${one.id}/reopen`, { method: "POST", cookie });
    expect(Thread.parse(await open.json())).toMatchObject({ status: "open", resolvedAt: null });
    expect((await t.api("/api/threads/not-a-thread/resolve", { method: "POST", cookie })).status).toBe(404);
  });

  test("a token can't take a thread out of resolved", async () => {
    const one = await made();
    await t.api(`/api/threads/${one.id}/resolve`, { method: "POST", cookie });
    const refused = await reply(one.id, { body: "Done", marksFixed: true }, { bearer: token });
    expect(refused.status).toBe(409);
  });

  test("a reply goes by the thread's status when it's written, not when it was asked for", async () => {
    const { db } = t.server;
    const race = async (threadId: string, json: Record<string, unknown>, status: "resolved" | "fixed") => {
      let answer: Promise<Response> | undefined;
      await db.transaction(async (tx) => {
        // The thread changes, and isn't committed until the reply is waiting for it.
        await tx.update(threads).set({ status, fixedVersion: 1 }).where(eq(threads.id, threadId));
        answer = reply(threadId, json, { bearer: token });
        await Bun.sleep(300);
      });
      const code = (await answer)?.status;
      const [row] = await db.select().from(threads).where(eq(threads.id, threadId));
      return { code, status: row?.status };
    };
    const resolved = await made();
    expect(await race(resolved.id, { body: "Done", marksFixed: true }, "resolved")).toEqual({
      code: 409,
      status: "resolved",
    });
    const fixed = await made();
    expect(await race(fixed.id, { body: "Not quite" }, "fixed")).toEqual({ code: 200, status: "open" });
  });

  test("a thread's number is never reused, even after its only comment is deleted", async () => {
    const one = await made();
    await t.api(`/api/comments/${one.comments[0]?.id}`, { method: "DELETE", bearer: token });
    expect((await made()).n).toBe(one.n + 1);
  });

  test("you edit or delete only your own comment, for 24 hours", async () => {
    const one = await made();
    const commentId = one.comments[0]?.id as string;
    const url = `/api/comments/${commentId}`;
    expect((await t.api(url, { method: "PATCH", bearer: reviewer, json: { body: "Mine now" } })).status).toBe(
      403,
    );
    const edited = await t.api(url, { method: "PATCH", bearer: token, json: { body: "Better" } });
    expect(Comment.parse(await edited.json()).body).toBe("Better");
    expect((await t.api(url, { method: "DELETE", bearer: reviewer })).status).toBe(403);
    expect((await t.api(url, { method: "PATCH", json: { body: "x" } })).status).toBe(401);

    const later = await made();
    t.clock.advance(25 * 3600_000);
    expect(
      (
        await t.api(`/api/comments/${later.comments[0]?.id}`, {
          method: "PATCH",
          bearer: token,
          json: { body: "x" },
        })
      ).status,
    ).toBe(403);
    expect((await t.api(url, { method: "DELETE", bearer: token })).status).toBe(403);

    const fresh = await made();
    expect(
      (await t.api(`/api/comments/${fresh.comments[0]?.id}`, { method: "DELETE", bearer: token })).status,
    ).toBe(200);
    const list = z
      .array(Thread)
      .parse(await (await t.api(`/api/artifacts/${id}/threads`, { bearer: token })).json());
    expect(list.some((row) => row.id === fresh.id)).toBe(false);
  });

  test("a comment written in a browser is changed only from a browser", async () => {
    const inBrowser = Thread.parse(
      await (
        await t.api(`/api/artifacts/${id}/threads`, {
          method: "POST",
          cookie,
          json: { pageKey: "plan", anchor: null, body: "From me", version: 1 },
        })
      ).json(),
    );
    const browserUrl = `/api/comments/${inBrowser.comments[0]?.id}`;
    const byToken = (await made()).comments[0]?.id as string;
    const tokenUrl = `/api/comments/${byToken}`;

    expect((await t.api(browserUrl, { method: "PATCH", bearer: token, json: { body: "x" } })).status).toBe(
      403,
    );
    expect((await t.api(browserUrl, { method: "DELETE", bearer: token })).status).toBe(403);
    expect(
      (await t.api(tokenUrl, { method: "PATCH", bearer: token, json: { body: "Agent's" } })).status,
    ).toBe(200);
    expect((await t.api(browserUrl, { method: "PATCH", cookie, json: { body: "Mine" } })).status).toBe(200);
    expect((await t.api(tokenUrl, { method: "PATCH", cookie, json: { body: "Fixed" } })).status).toBe(200);
    expect((await t.api(tokenUrl, { method: "DELETE", bearer: token })).status).toBe(200);
    expect((await t.api(browserUrl, { method: "DELETE", cookie })).status).toBe(200);
  });

  test("deleting one reply keeps the thread", async () => {
    const one = await made();
    const added = Comment.parse(await (await reply(one.id, { body: "More" }, { bearer: token })).json());
    expect((await t.api(`/api/comments/${added.id}`, { method: "DELETE", bearer: token })).status).toBe(200);
    const list = z
      .array(Thread)
      .parse(await (await t.api(`/api/artifacts/${id}/threads`, { bearer: token })).json());
    expect(list.find((row) => row.id === one.id)?.comments).toHaveLength(1);
  });

  test("decisions: people only, and status reports the latest", async () => {
    const decide = (json: unknown, auth: { bearer?: string; cookie?: string }) =>
      t.api(`/api/artifacts/${id}/decisions`, { method: "POST", json, ...auth });
    expect((await decide({ version: 1, kind: "approved" }, { bearer: token })).status).toBe(403);
    expect((await decide({ version: 9, kind: "approved" }, { cookie })).status).toBe(400);
    const made_ = await decide({ version: 1, kind: "changes_requested", note: "Tighten it" }, { cookie });
    expect(made_.status).toBe(200);
    const status = ArtifactReviewStatus.parse(
      await (await t.api(`/api/artifacts/${id}/status`, { bearer: token })).json(),
    );
    expect(status).toMatchObject({
      version: 1,
      decision: "changes_requested",
      note: "Tighten it",
      decisionVersion: 1,
    });
    expect(status.open.length).toBeGreaterThan(0);
  });

  test("the comment rate limit is 30 a minute", async () => {
    const results: number[] = [];
    t.clock.advance(61_000);
    for (let i = 0; i < 31; i++)
      results.push((await thread({ pageKey: "plan", anchor: null }, reviewer)).status);
    expect(results.filter((status) => status === 200)).toHaveLength(30);
    expect(results.at(-1)).toBe(429);
    t.clock.advance(61_000);
  });

  test("archived: read-only, and reads still work", async () => {
    expect((await t.api(`/api/artifacts/${id}/archive`, { method: "POST", bearer: token })).status).toBe(200);
    expect(await error(await thread())).toBe("read_only");
    const list = z
      .array(Thread)
      .parse(await (await t.api(`/api/artifacts/${id}/threads`, { bearer: token })).json());
    const one = list[0] as { id: string };
    expect(await error(await t.api(`/api/threads/${one.id}/resolve`, { method: "POST", cookie }))).toBe(
      "read_only",
    );
    expect(await error(await reply(one.id, { body: "x" }, { bearer: token }))).toBe("read_only");
    const decided = await t.api(`/api/artifacts/${id}/decisions`, {
      method: "POST",
      cookie,
      json: { version: 1, kind: "approved" },
    });
    expect(await error(decided)).toBe("read_only");
    expect((await t.api(`/api/artifacts/${id}/unarchive`, { method: "POST", bearer: token })).status).toBe(
      200,
    );
  });

  test("publishing re-anchors: a changed frame is reported, and a missing one is orphaned", async () => {
    const before = await made();
    const changed = PublishResult.parse(
      await (await publish(t, token, { frameHash: "c".repeat(64) })).json(),
    );
    expect(changed.threadsOnChanged).toContain(before.n);
    const list = z
      .array(Thread)
      .parse(await (await t.api(`/api/artifacts/${id}/threads`, { bearer: token })).json());
    expect(list.find((row) => row.id === before.id)?.anchorState).toBe("updated");

    const gone = PublishResult.parse(await (await publish(t, token, { frameKey: "renamed" })).json());
    expect(gone.orphaned).toContain(before.n);
  });

  test("a comment on an older version is checked against the latest one", async () => {
    // The latest version has no "live-view" frame, and the plan as it was.
    const all = () => t.server.db.select().from(threads).where(eq(threads.artifactId, id)).orderBy(threads.n);
    const others = await all();
    const late = await made();
    expect(late).toMatchObject({ createdVersion: 1, anchorState: "orphaned" });
    expect(late.crop).toContain("crops/");
    const block = { type: "block", blockKey: "intro/p1" };
    expect((await made({ pageKey: "plan", anchor: block })).anchorState).toBe("ok");
    expect((await made({ pageKey: "plan", anchor: null })).anchorState).toBe("ok");
    // Only the new thread is looked at.
    expect((await all()).slice(0, others.length)).toEqual(others);
  });

  test("a comment made during a publish is checked against the version it makes", async () => {
    const slug = "during";
    const { id: page } = await published(t, token, { slug });
    let publishing: Promise<Response> | undefined;
    let commenting: Promise<Response> | undefined;
    await t.server.db.transaction(async (tx) => {
      await lockArtifact(tx, page, "content");
      const queued = async (n: number) => {
        const waiting = sql`select 1 from pg_locks where locktype = 'advisory' and not granted
          and database = (select oid from pg_database where datname = current_database())`;
        while ((await tx.execute(waiting)).length < n) await Bun.sleep(20);
      };
      // Both wait for the lock, the publish first.
      publishing = publish(t, token, { slug, frameKey: "renamed" });
      await queued(1);
      commenting = t.api(`/api/artifacts/${page}/threads`, {
        method: "POST",
        bearer: token,
        json: {
          pageKey: "mocks",
          anchor: { type: "frame", frameKey: "live-view", x: 0.5, y: 0.5 },
          body: "Move this up",
          version: 1,
        },
      });
      await queued(2);
    });
    expect((await publishing)?.status).toBe(200);
    expect(Thread.parse(await (await commenting)?.json()).anchorState).toBe("orphaned");
  });

  test("a token never reads as its person, named or not, and only a browser writes as one", async () => {
    await publish(t, token, { slug: "identity" });
    const { id } = (await (
      await t.api("/api/artifacts/by-slug/camerabuddy/identity", { bearer: token })
    ).json()) as {
      id: string;
    };
    const made = await t.api(`/api/artifacts/${id}/threads`, {
      method: "POST",
      bearer: token,
      json: { pageKey: "plan", anchor: null, body: "From a script with no name", version: 1 },
    });
    expect(((await made.json()) as { author: unknown }).author).toEqual({
      name: "Zahin's agent",
      kind: "agent",
    });
    const versions = (await (await t.api(`/api/artifacts/${id}/versions`, { bearer: token })).json()) as {
      agent: string;
    }[];
    expect(versions[0]?.agent).toBe("Zahin's agent");
    const signedIn = await signIn(t, OWNER.email, OWNER.password);
    const person = await t.api(`/api/artifacts/${id}/threads`, {
      method: "POST",
      cookie: signedIn,
      json: { pageKey: "plan", anchor: null, body: "From me", version: 1 },
    });
    expect(((await person.json()) as { author: unknown }).author).toEqual({
      name: OWNER.name,
      kind: "person",
    });
  });
});
