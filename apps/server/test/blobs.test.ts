import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { CLI_SCOPES } from "@artifacts/schema";
import { and, eq } from "drizzle-orm";
import { artifacts, blobs, editDocs, tokens, versions } from "../src/db/schema.ts";
import { collectGarbage } from "../src/jobs/index.ts";
import { blobKey } from "../src/layout.ts";
import { knownBlobs, putBlob, verifyBlobs } from "../src/publish/blobs.ts";
import { PIECE_BYTES } from "../src/s3.ts";
import { claim, json, mcp, OWNER, signIn, startTestServer, type TestServer } from "./helpers.ts";
import { file, hash, publish } from "./publish-helper.ts";

/**
 * A `blobs` row promises that the object is there and holds those bytes (05). Both halves of that: what a
 * commit may delete, and what clean-up may.
 */
describe("stored files", () => {
  let t: TestServer;
  let token: string;
  let orgId: string;
  const bytes = (text: string) => new TextEncoder().encode(text);
  const upload = (name: string, body: string) => t.server.bucket.put(blobKey(name), bytes(body));
  const stored = async (name: string) => {
    const object = await t.server.bucket.get(blobKey(name));
    return object && new TextDecoder().decode(object.body);
  };
  const recorded = async (name: string) => (await knownBlobs(t.server.deps, orgId, [name])).has(name);

  /** The server's own bucket, with something done after one of its calls, once. */
  const after = (method: "get" | "open" | "delete", when: (key: string) => boolean, then: () => unknown) => {
    const { bucket } = t.server;
    // As another request would: not inside the transaction that made the call.
    const outside = AsyncLocalStorage.snapshot();
    const original = bucket[method].bind(bucket) as (key: string, ...rest: unknown[]) => Promise<unknown>;
    let done = false;
    Object.assign(bucket, {
      [method]: async (key: string, ...rest: unknown[]) => {
        const hit = !done && when(key);
        if (hit) done = true;
        // Before a delete, after a read: either way, in the window that call opens.
        if (hit && method === "delete") await outside(then);
        const result = await original(key, ...rest);
        if (hit && method !== "delete") await outside(then);
        return result;
      },
    });
  };
  /** Whatever `work` does, or a second of it when it's waiting for the caller. */
  const aWhile = (work: Promise<unknown>) => Promise.race([work, Bun.sleep(1000)]);

  beforeAll(async () => {
    t = await startTestServer();
    ({ token, orgId } = await claim(t));
    await t.server.db.update(tokens).set({ scopes: [...CLI_SCOPES] });
    await t.api("/api/wikis", { method: "POST", bearer: token, json: { slug: "brain", name: "Brain" } });
  });
  afterAll(() => t.stop());
  beforeEach(() => {
    for (const method of ["get", "open", "delete"]) Reflect.deleteProperty(t.server.bucket, method);
  });

  test("the right bytes stay when a commit gives the wrong size", async () => {
    const body = `right ${crypto.randomUUID()}`;
    await upload(hash(body), body);
    const size = body.length;
    const [good, bad] = await Promise.allSettled([
      verifyBlobs(t.server.deps, orgId, new Map([[hash(body), size]])),
      verifyBlobs(t.server.deps, orgId, new Map([[hash(body), size + 1]])),
    ]);
    expect([good.status, bad.status]).toEqual(["fulfilled", "rejected"]);
    expect(await stored(hash(body))).toBe(body);
    expect(await recorded(hash(body))).toBe(true);
  });

  test("the wrong bytes are deleted, but not ones that replaced them", async () => {
    const body = `wanted ${crypto.randomUUID()}`;
    const name = hash(body);
    const verify = () => verifyBlobs(t.server.deps, orgId, new Map([[name, null]]));
    await upload(name, "something else");
    await expect(verify()).rejects.toMatchObject({ code: "invalid" });
    expect(await stored(name)).toBeNull();

    await upload(name, "something else");
    after(
      "open",
      (key) => key === blobKey(name),
      () => upload(name, body),
    );
    await expect(verify()).rejects.toMatchObject({ code: "invalid" });
    expect(await stored(name)).toBe(body);
    await verify();
    expect(await recorded(name)).toBe(true);
  });

  test("a file replaced or deleted between reading and recording isn't recorded", async () => {
    for (const next of ["other bytes", null]) {
      const body = `moving ${crypto.randomUUID()}`;
      const name = hash(body);
      await upload(name, body);
      after(
        "open",
        (key) => key === blobKey(name),
        () => (next ? upload(name, next) : t.server.bucket.delete(blobKey(name))),
      );
      const verify = verifyBlobs(t.server.deps, orgId, new Map([[name, null]]));
      await expect(verify).rejects.toMatchObject({ code: "conflict" });
      expect(await recorded(name)).toBe(false);
    }
  });

  test("bytes the server made are stored again if clean-up takes them before they're recorded", async () => {
    const body = `made ${crypto.randomUUID()}`;
    const { bucket } = t.server;
    const put = bucket.put.bind(bucket);
    let taken = false;
    Object.assign(bucket, {
      put: async (...args: Parameters<typeof put>) => {
        const result = await put(...args);
        if (!taken) await bucket.delete(args[0]);
        taken = true;
        return result;
      },
    });
    try {
      await putBlob(t.server.deps, orgId, bytes(body), "text/plain");
    } finally {
      Reflect.deleteProperty(bucket, "put");
    }
    expect(await stored(hash(body))).toBe(body);
    expect(await recorded(hash(body))).toBe(true);
  });

  test("a big file is hashed in pieces, never held whole", async () => {
    const { bucket } = t.server;
    const body = new Uint8Array(2 * PIECE_BYTES + 5).fill(7);
    const name = createHash("sha256").update(body).digest("hex");
    await bucket.put(blobKey(name), body);
    const open = bucket.open.bind(bucket);
    const sizes: number[] = [];
    Object.assign(bucket, {
      get: () => Promise.reject(new Error("read whole")),
      open: async (key: string) => {
        const object = await open(key);
        if (!object) return null;
        const pieces = async function* () {
          for await (const piece of object.pieces) {
            sizes.push(piece.length);
            yield piece;
          }
        };
        return { ...object, pieces: pieces() };
      },
    });
    await verifyBlobs(t.server.deps, orgId, new Map([[name, body.length]]));
    expect(sizes).toEqual([PIECE_BYTES, PIECE_BYTES, 5]);
    expect((await knownBlobs(t.server.deps, orgId, [name])).get(name)).toBe(body.length);
  });

  /** Every file a version names is stored and recorded. */
  const whole = async (slug: string) => {
    const [row] = await t.server.db
      .select({ files: versions.files })
      .from(versions)
      .innerJoin(
        artifacts,
        and(eq(artifacts.id, versions.artifactId), eq(versions.n, artifacts.latestVersion)),
      )
      .where(eq(artifacts.slug, slug));
    const missing = [];
    for (const [path, { hash }] of Object.entries(row?.files ?? {}))
      if ((await stored(hash)) === null || !(await recorded(hash))) missing.push(path);
    expect(Object.keys(row?.files ?? {}).length).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  };

  test("a publish during clean-up keeps its files, or is told to publish again", async () => {
    const old = file("notes.txt", `uploaded long ago ${crypto.randomUUID()}`, "text/plain");
    await upload(old.sha256, old.body);
    t.clock.advance(25 * 3600_000);
    let during: Promise<Response> | undefined;
    after(
      "delete",
      (key) => key === blobKey(old.sha256),
      () => {
        during = publish(t, token, { slug: "during", extra: [old] });
        return aWhile(during);
      },
    );
    expect((await collectGarbage(t.server.deps)).deleted).toBeGreaterThan(0);
    const first = await during;
    if (first?.status !== 200) {
      expect(first?.status).toBe(409);
      expect((await publish(t, token, { slug: "during", extra: [old] })).status).toBe(200);
    }
    await whole("during");
  });

  test("a checkpoint keeps a file that clean-up was about to take", async () => {
    // Signed in lately enough to delete for good.
    const owner = await signIn(t, OWNER.email, OWNER.password);
    const article = async (slug: string, text: string) => {
      const response = await mcp(t, token, "tools/call", {
        name: "artifacts_publish_article",
        arguments: { project: "brain", slug, title: "Plan", summary: "A plan.", markdown: text },
      });
      const { result } = await json<{ result: { isError?: boolean } }>(response);
      expect(result.isError).toBeFalsy();
      const [row] = await t.server.db.select().from(artifacts).where(eq(artifacts.slug, slug));
      return row?.id as string;
    };
    const edit = async (id: string, ops: object[]) => {
      await t.api(`/api/artifacts/${id}/doc/maintained`, {
        method: "PUT",
        cookie: owner,
        json: { agentMaintained: true },
      });
      const path = `/api/artifacts/${id}/doc/ops`;
      return json<{ version: number | null }>(
        await t.api(path, { method: "POST", bearer: token, json: { ops, checkpoint: true } }),
      );
    };
    // The Markdown a checkpoint writes, stored once by a page that is then gone for good.
    const gone = await article("gone", "# Plan\n");
    const insert = { op: "insert", after: null, markdown: "The same words as before." };
    expect((await edit(gone, [insert])).version).toBe(2);
    const [made] = await t.server.db
      .select({ files: versions.files })
      .from(versions)
      .where(and(eq(versions.artifactId, gone), eq(versions.n, 2)));
    const words = made?.files["doc.md"]?.hash as string;
    await t.server.db.delete(editDocs).where(eq(editDocs.artifactId, gone));
    const kept = await article("kept", "# Plan\n");
    await t.api(`/api/artifacts/${gone}/delete`, { method: "POST", cookie: owner });
    expect((await t.api(`/api/artifacts/${gone}`, { method: "DELETE", cookie: owner })).status).toBe(200);
    expect(await recorded(words)).toBe(true);

    t.clock.advance(25 * 3600_000);
    let cleaning: Promise<unknown> | undefined;
    after(
      "get",
      (key) => key === blobKey(words),
      () => {
        cleaning = collectGarbage(t.server.deps);
        return aWhile(cleaning);
      },
    );
    expect((await edit(kept, [insert])).version).toBe(2);
    expect(cleaning).toBeDefined();
    await cleaning;
    await whole("kept");
    const rows = await t.server.db.select().from(blobs).where(eq(blobs.hash, words));
    expect(rows).toHaveLength(1);
  });

  test("clean-up that the bucket keeps waiting gives way to people who publish", async () => {
    const old = `unused ${crypto.randomUUID()}`;
    await upload(hash(old), old);
    t.clock.advance(3 * 24 * 3600_000);
    const { bucket } = t.server;
    const asked = Promise.withResolvers<void>();
    const head = bucket.head.bind(bucket);
    Object.assign(bucket, {
      head: (key: string) => {
        if (key !== blobKey(hash(old))) return head(key);
        asked.resolve();
        return new Promise(() => {});
      },
    });
    try {
      const cleaning = collectGarbage(t.server.deps, 500).then(
        () => "finished",
        (error) => String(error),
      );
      await asked.promise;
      const made = await Promise.race([
        putBlob(t.server.deps, orgId, bytes(`new ${crypto.randomUUID()}`), "text/plain").catch(String),
        Bun.sleep(5000).then(() => "still waiting"),
      ]);
      expect(await cleaning).toContain("too long");
      expect(made).not.toBe("still waiting");
    } finally {
      Reflect.deleteProperty(bucket, "head");
    }
    expect(await stored(hash(old))).toBe(old);
  });
});
