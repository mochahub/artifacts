import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Artifact, DAY_MS, PublishPrepared, PublishResult, VersionRow } from "@artifacts/schema";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Caller } from "../../src/auth/caller.ts";
import { RateLimits } from "../../src/auth/rate-limit.ts";
import { systemClock } from "../../src/clock.ts";
import { lockArtifact } from "../../src/db/locks.ts";
import { artifactAccess } from "../../src/db/schema.ts";
import type { Deps } from "../../src/deps.ts";
import { beginCommit, OPEN_COMMITS_MAX, WAITING_COMMITS_MAX } from "../../src/publish/routes.ts";
import {
  claim,
  code as error,
  OWNER,
  orgToken,
  signIn,
  startTestServer,
  type TestServer,
} from "../helpers.ts";
import { file, hash, makeAccount, makePerson, publish, published } from "../publish-helper.ts";

describe("open commits", () => {
  test("one caller runs a few commits at once; more wait their turn, and past the line they're refused", async () => {
    const deps = { limits: new RateLimits(systemClock) } as unknown as Deps;
    const token = (tokenId: string) => ({ kind: "orgToken", tokenId }) as unknown as Caller;
    const held = await Promise.all(
      Array.from({ length: OPEN_COMMITS_MAX }, () => beginCommit(deps, token("a"))),
    );
    const through: number[] = [];
    const line = Array.from({ length: WAITING_COMMITS_MAX }, (_, i) =>
      beginCommit(deps, token("a")).then((release) => {
        through.push(i);
        return release;
      }),
    );
    await expect(beginCommit(deps, token("a"))).rejects.toMatchObject({ code: "rate_limited" });
    (await beginCommit(deps, token("b")))();
    expect(through).toEqual([]);
    held[0]?.();
    held[0]?.();
    (await line[0])?.();
    await line[1];
    expect(through).toEqual([0, 1]);
    for (const release of held.slice(1)) release();
    for (const waiting of line.slice(1)) (await waiting)();
    (await beginCommit(deps, token("a")))();
  });
});

describe("publishing", () => {
  let t: TestServer;
  let owner: Awaited<ReturnType<typeof claim>>;
  const bySlug = (slug: string) =>
    t.api(`/api/artifacts/by-slug/camerabuddy/${slug}`, { bearer: owner.token });
  const artifact = async (slug: string) => Artifact.parse(await (await bySlug(slug)).json());
  beforeAll(async () => {
    t = await startTestServer();
    owner = await claim(t);
  });
  afterAll(() => t.stop());

  test("a commit counts against the caller's open commits", async () => {
    const me = { kind: "person", person: { id: owner.person.id } } as unknown as Caller;
    const deps = t.server.deps;
    const held = await Promise.all(Array.from({ length: OPEN_COMMITS_MAX }, () => beginCommit(deps, me)));
    const line = Array.from({ length: WAITING_COMMITS_MAX }, () => beginCommit(deps, me));
    const commit = () => t.api("/api/publish/commit", { method: "POST", bearer: owner.token, json: {} });
    try {
      expect((await commit()).status).toBe(429);
    } finally {
      for (const release of held) release();
      for (const waiting of line) (await waiting)();
    }
    expect((await commit()).status).toBe(400);
  });

  test("the first publish makes the project, the artifact and v1", async () => {
    const response = await publish(t, owner.token);
    expect(response.status).toBe(200);
    const result = PublishResult.parse(await response.json());
    expect(result).toMatchObject({
      version: 1,
      url: "http://viewer.test/camerabuddy/roadmap",
      changes: { frames: { added: ["live-view"] } },
    });
    expect(result.uploaded.files).toBe(3);
    expect(await artifact("roadmap")).toMatchObject({ latestVersion: 1, visibility: "org" });
  });

  test("publishing the same thing uploads nothing and reports no changes", async () => {
    const result = PublishResult.parse(await (await publish(t, owner.token)).json());
    expect(result.version).toBe(2);
    expect(result.uploaded.files).toBe(0);
    expect(result.reused).toBe(3);
    expect(result.changes.frames).toEqual({ added: [], removed: [], changed: [] });
  });

  test("a changed frame is reported", async () => {
    const result = PublishResult.parse(
      await (await publish(t, owner.token, { frameHash: hash("v3") })).json(),
    );
    expect(result.version).toBe(3);
    expect(result.changes.frames.changed).toEqual(["live-view"]);
  });

  test("the article is re-sanitized by the server", async () => {
    const { id } = await artifact("roadmap");
    const response = await t.api(`/api/artifacts/${id}/v/1/article/plan`, { bearer: owner.token });
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe("attachment");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const html = await response.text();
    expect(html).toContain('data-block="intro/p1"');
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("<script");
  });

  test("content that doesn't match its hash is refused and deleted, so nobody can reuse it", async () => {
    const victim = file("victim.html", `the real content ${Bun.randomUUIDv7()}`);
    const tampered = await publish(t, owner.token, { slug: "bad", extra: [victim], tamper: victim.sha256 });
    expect(await error(tampered)).toBe("invalid");
    expect(await t.server.bucket.get(`blobs/${victim.sha256}`)).toBeNull();
    const honest = await publish(t, owner.token, { slug: "good", extra: [victim] });
    expect(honest.status).toBe(200);
    const object = await t.server.bucket.get(`blobs/${victim.sha256}`);
    expect(new TextDecoder().decode(object?.body)).toBe(victim.body);
  });

  test("a presigned PUT can't replace an object", async () => {
    const body = `only once ${Bun.randomUUIDv7()}`;
    const one = file("x.bin", body, "application/octet-stream");
    const prepared = PublishPrepared.parse(
      await (
        await t.api("/api/publish/prepare", {
          method: "POST",
          bearer: owner.token,
          json: { project: "camerabuddy", slug: "put", title: "x", files: [{ ...one, body: undefined }] },
        })
      ).json(),
    );
    const put = prepared.missing[0];
    if (!put) throw new Error("expected a missing file");
    expect((await fetch(put.url, { method: "PUT", headers: put.headers, body })).status).toBe(200);
    const again = await fetch(put.url, {
      method: "PUT",
      headers: put.headers,
      body: "x".repeat(body.length),
    });
    expect(again.status).toBe(412);
  });

  test("an expired or forged upload id is refused", async () => {
    const commit = (uploadId: string) =>
      t.api("/api/publish/commit", {
        method: "POST",
        bearer: owner.token,
        json: { uploadId, files: {}, pages: [], frames: [], blocks: [] },
      });
    expect(await error(await commit("forged.signature"))).toBe("invalid");
    const prepared = await t.api("/api/publish/prepare", {
      method: "POST",
      bearer: owner.token,
      json: { project: "camerabuddy", slug: "late", title: "Late", files: [] },
    });
    const { uploadId } = PublishPrepared.parse(await prepared.json());
    t.clock.advance(DAY_MS);
    expect(await error(await commit(uploadId))).toBe("invalid");
    expect((await bySlug("late")).status).toBe(404);
  });

  test("permissions: no caller, a reviewer, and someone else's private slug", async () => {
    expect((await t.api("/api/publish/prepare", { method: "POST", json: {} })).status).toBe(401);
    expect((await t.api("/api/publish/commit", { method: "POST", json: {} })).status).toBe(401);
    expect(
      (await t.api("/api/publish/prepare", { method: "POST", bearer: owner.token, json: {} })).status,
    ).toBe(400);
    const body = { project: "p", slug: "demo", title: "x", files: [] };
    expect((await t.api("/api/publish/prepare", { method: "POST", json: body })).status).toBe(401);

    const reviewer = (await makePerson(t, owner.orgId, "reviewer")).token;
    expect(
      await error(await t.api("/api/publish/prepare", { method: "POST", bearer: reviewer, json: body })),
    ).toBe("forbidden");

    await publish(t, owner.token, { slug: "private", visibility: "me" });
    const member = (await makePerson(t, owner.orgId, "member")).token;
    const denied = await t.api("/api/publish/prepare", {
      method: "POST",
      bearer: member,
      json: { ...body, project: "camerabuddy", slug: "private" },
    });
    expect(await error(denied)).toBe("conflict");
    const other = await t.api("/api/publish/prepare", {
      method: "POST",
      bearer: member,
      json: { ...body, project: "camerabuddy", slug: "roadmap" },
    });
    expect(await error(other)).toBe("forbidden");
  });

  test("render redirects only serve hashes this artifact uses", async () => {
    const { id, renderHash: render } = await published(t, owner.token, {
      slug: "renders",
      frameHash: hash("renders"),
    });
    const ok = await t.api(`/api/artifacts/${id}/r/${render}`, {
      bearer: owner.token,
      redirect: "manual",
    });
    expect(ok.status).toBe(302);
    const location = ok.headers.get("location") as string;
    expect(location).toContain(`blobs/${render}`);
    const image = await fetch(location);
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/webp");
    const other = await t.api(`/api/artifacts/${id}/r/${"0".repeat(64)}`, { bearer: owner.token });
    expect(other.status).toBe(404);
    expect((await t.api(`/api/artifacts/${id}/r/${render}`)).status).toBe(401);
    expect((await t.api(`/api/artifacts/not-a-uuid/r/${render}`, { bearer: owner.token })).status).toBe(404);
  });

  test("a published file's link saves it, with the type it was stored with", async () => {
    const drawing = file("drawing.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>', "image/svg+xml");
    const clip = file("clip.mp4", "0123456789", "video/mp4");
    const { id } = await published(t, owner.token, { slug: "as-files", extra: [drawing, clip] });
    const bundle = await t.api("/api/library/projects/camerabuddy/as-files/bundle", { bearer: owner.token });
    const { files } = (await bundle.json()) as { files: { path: string; url: string }[] };
    for (const [path, type] of [
      ["index.html", "text/html"],
      ["drawing.svg", "image/svg+xml"],
      ["clip.mp4", "video/mp4"],
    ] as const) {
      const entry = files.find((one) => one.path === path);
      const hash = entry?.url.match(/blobs\/([0-9a-f]{64})/)?.[1];
      const render = await t.api(`/api/artifacts/${id}/r/${hash}`, {
        bearer: owner.token,
        redirect: "manual",
      });
      for (const url of [entry?.url, render.headers.get("location")]) {
        const got = await fetch(url as string);
        expect(got.headers.get("content-type")).toBe(type);
        expect(got.headers.get("content-disposition")).toBe("attachment");
      }
    }
    // A player asks for parts of a file, which the signed link still answers.
    const video = files.find((one) => one.path === "clip.mp4")?.url as string;
    const part = await fetch(video, { headers: { Range: "bytes=2-4" } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("234");
  });

  test("a content type that isn't a plain media type is refused at prepare and at commit", async () => {
    const files = (type: string) => [{ path: "a.txt", sha256: hash("a"), size: 1, type }];
    const prepare = (type: string) =>
      t.api("/api/publish/prepare", {
        method: "POST",
        bearer: owner.token,
        json: { project: "camerabuddy", slug: "types", title: "Types", files: files(type) },
      });
    for (const bad of [
      "text/plain\r\nSet-Cookie: a=b",
      "html",
      "text/html\u0000",
      `text/${"x".repeat(300)}`,
    ]) {
      expect(await error(await prepare(bad))).toBe("invalid");
    }
    const ok = await prepare("text/html; charset=utf-8");
    expect(ok.status).toBe(200);
    const { uploadId } = PublishPrepared.parse(await ok.json());
    const commit = await t.api("/api/publish/commit", {
      method: "POST",
      bearer: owner.token,
      json: {
        uploadId,
        files: { "a.txt": { hash: hash("a"), size: 1, type: "text/plain\r\nSet-Cookie: a=b" } },
        pages: [],
        frames: [],
        blocks: [],
      },
    });
    expect(await error(commit)).toBe("invalid");
  });

  test("a gallery keeps each item's type, so a video plays as one (SPEC §2: images or video)", async () => {
    const clip = file("clip.mp4", "not really a video", "video/mp4");
    const prepared = await t.api("/api/publish/prepare", {
      method: "POST",
      bearer: owner.token,
      json: {
        project: "camerabuddy",
        slug: "reel",
        title: "Reel",
        files: [{ path: clip.path, sha256: clip.sha256, size: clip.size, type: clip.type }],
      },
    });
    const ready = PublishPrepared.parse(await prepared.json());
    for (const missing of ready.missing) {
      await fetch(missing.url, { method: "PUT", headers: missing.headers, body: clip.body });
    }
    const committed = await t.api("/api/publish/commit", {
      method: "POST",
      bearer: owner.token,
      json: {
        uploadId: ready.uploadId,
        files: { [clip.path]: { hash: clip.sha256, size: clip.size, type: clip.type } },
        pages: [
          {
            key: "reel",
            kind: "gallery",
            title: "Reel",
            group: null,
            position: 0,
            meta: { items: [{ hash: clip.sha256, type: "video/mp4", caption: "Take one" }] },
          },
        ],
        frames: [],
        blocks: [],
      },
    });
    expect(committed.status).toBe(200);
    const { id } = await artifact("reel");
    const version = await t.api(`/api/artifacts/${id}/versions/1`, { bearer: owner.token });
    const { pages } = (await version.json()) as { pages: { meta: { items: unknown[] } }[] };
    expect(pages[0]?.meta.items).toEqual([{ hash: clip.sha256, type: "video/mp4", caption: "Take one" }]);
  });

  test("a session publishes as its person, whatever agent it names (04)", async () => {
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    const prepared = await t.api("/api/publish/prepare", {
      method: "POST",
      cookie,
      json: { project: "camerabuddy", slug: "by-hand", title: "By hand", files: [] },
    });
    const { uploadId } = PublishPrepared.parse(await prepared.json());
    const committed = await t.api("/api/publish/commit", {
      method: "POST",
      cookie,
      json: { uploadId, agent: "Claude Code", files: {}, pages: [], frames: [], blocks: [] },
    });
    expect(committed.status).toBe(200);
    const { id } = await artifact("by-hand");
    const list = z
      .array(VersionRow)
      .parse(await (await t.api(`/api/artifacts/${id}/versions`, { bearer: owner.token })).json());
    expect(list[0]).toMatchObject({ publishedBy: OWNER.name, agent: null });
  });

  describe("commit checks the right to publish again, under the artifact's lock", () => {
    let cookie: string;
    let writer: Awaited<ReturnType<typeof makeAccount>>;
    const vault = "held-vault";
    /** A ticket for an existing artifact, prepared now and committed later. */
    const held = async (slug: string, auth: { bearer?: string; cookie?: string }) => {
      const prepared = await t.api("/api/publish/prepare", {
        method: "POST",
        ...auth,
        json: { project: "camerabuddy", slug, title: "Held", files: [] },
      });
      expect(prepared.status).toBe(200);
      const { uploadId } = PublishPrepared.parse(await prepared.json());
      return () =>
        t.api("/api/publish/commit", {
          method: "POST",
          ...auth,
          json: { uploadId, files: {}, pages: [], frames: [], blocks: [] },
        });
    };
    const latest = async (id: string) =>
      Artifact.parse(await (await t.api(`/api/artifacts/${id}`, { cookie })).json()).latestVersion;
    const grant = async (id: string) => {
      const added = await t.api(`/api/artifacts/${id}/access`, {
        method: "POST",
        cookie,
        json: { email: writer.email, permission: "publish" },
      });
      expect(added.status).toBe(200);
    };
    const move = async (id: string) => {
      const moved = await t.api(`/api/artifacts/${id}`, {
        method: "PATCH",
        cookie,
        json: { project: vault },
      });
      expect(moved.status).toBe(200);
    };

    beforeAll(async () => {
      cookie = await signIn(t, OWNER.email, OWNER.password);
      writer = await makeAccount(t, owner.orgId, "member");
      await published(t, owner.token, { project: vault, slug: "first" });
      const restricted = await t.api(`/api/projects/${vault}/access`, {
        method: "PATCH",
        cookie,
        json: { restricted: true },
      });
      expect(restricted.status).toBe(200);
    });

    test("an ordinary republish still commits", async () => {
      const { id } = await published(t, owner.token, { slug: "held-ok" });
      await grant(id);
      expect((await (await held("held-ok", { cookie: writer.cookie }))()).status).toBe(200);
      expect(await latest(id)).toBe(2);
    });

    test("a ticket for an artifact that moved since is refused, and writes nothing", async () => {
      const { id } = await published(t, owner.token, { slug: "held-moved" });
      await grant(id);
      const commit = await held("held-moved", { cookie: writer.cookie });
      await t.api(`/api/artifacts/${id}/access/${writer.id}`, { method: "DELETE", cookie });
      await move(id);
      expect(await error(await commit())).toBe("conflict");
      expect(await latest(id)).toBe(1);
    });

    test("an organization token's ticket is refused once its artifact leaves the spaces it reaches", async () => {
      const ci = (await orgToken(t, cookie, { scopes: ["read", "publish", "org"] })).token;
      const { id } = await published(t, ci, { slug: "held-by-ci" });
      const commit = await held("held-by-ci", { bearer: ci });
      await move(id);
      expect(await error(await commit())).toBe("conflict");
      expect(await latest(id)).toBe(1);
    });

    test("a grant removed while the commit waits for the lock is honoured", async () => {
      const { id } = await published(t, owner.token, { slug: "held-race" });
      await grant(id);
      const commit = await held("held-race", { cookie: writer.cookie });
      let committing: Promise<Response> | undefined;
      await t.server.db.transaction(async (tx) => {
        await lockArtifact(tx, id, "content");
        committing = commit();
        const waiting = sql`select 1 from pg_locks where locktype = 'advisory' and not granted
          and database = (select oid from pg_database where datname = current_database())`;
        while ((await tx.execute(waiting)).length < 1) await Bun.sleep(20);
        await tx.delete(artifactAccess).where(eq(artifactAccess.artifactId, id));
      });
      expect(await error(await (committing as Promise<Response>))).toBe("forbidden");
      expect(await latest(id)).toBe(1);
    });
  });

  test("commit takes no more files than prepare does", async () => {
    const prepared = await t.api("/api/publish/prepare", {
      method: "POST",
      bearer: owner.token,
      json: { project: "camerabuddy", slug: "many", title: "Many", files: [] },
    });
    const { uploadId } = PublishPrepared.parse(await prepared.json());
    const files = Object.fromEntries(
      Array.from({ length: 20_001 }, (_, i) => [
        `f${i}.txt`,
        { hash: hash(`f${i}`), size: 1, type: "text/plain" },
      ]),
    );
    const commit = await t.api("/api/publish/commit", {
      method: "POST",
      bearer: owner.token,
      json: { uploadId, files, pages: [], frames: [], blocks: [] },
    });
    expect(await error(commit)).toBe("too_large");

    // Renders count too: each is looked up, and downloaded if it's new.
    const frames = Array.from({ length: 5001 }, (_, i) => ({
      pageKey: "mocks",
      boardKey: "main",
      frameKey: `f${i}`,
      title: null,
      device: null,
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      contentHash: hash(`c${i}`),
      renders: Object.fromEntries(["1x", "2x", "3x", "thumb"].map((size) => [size, hash(`${size}${i}`)])),
      livePath: null,
    }));
    const withRenders = await t.api("/api/publish/commit", {
      method: "POST",
      bearer: owner.token,
      json: { uploadId, files: {}, pages: [], frames, blocks: [] },
    });
    expect(await error(withRenders)).toBe("too_large");
  });

  test("a backend module over the code limit is refused at commit, before it can be fetched per request", async () => {
    const big = `export default { fetch() { return new Response("x"); } };//${"x".repeat(1024 * 1024)}`;
    const response = await publish(t, owner.token, { slug: "bigbackend", backend: big });
    expect(await error(response)).toBe("too_large");
    expect((await bySlug("bigbackend")).status).toBe(404);
  });
});
