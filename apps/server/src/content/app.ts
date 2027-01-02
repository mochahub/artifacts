import { normalizeTrustedOrigins } from "@artifacts/schema";
import { and, eq, isNull } from "drizzle-orm";
import type { Context } from "hono";
import { findArtifact } from "../auth/access.ts";
import type { Caller } from "../auth/caller.ts";
import { can } from "../auth/can.ts";
import { guestCaller } from "../auth/resolve.ts";
import { personView } from "../auth/sessions.ts";
import { findOrg } from "../db/index.ts";
import { people, versions } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { createApp } from "../http/app.ts";
import { ApiError } from "../http/errors.ts";
import { blobKey } from "../layout.ts";
import { bucketOrigin, PIECE_BYTES } from "../s3.ts";
import anchorScript from "./anchor.js" with { type: "text" };
import { injectAnchors, isHtml } from "./anchor-html.ts";
import { BlobCache } from "./blob-cache.ts";
import { corsPreflight, runBackend } from "./proxy.ts";
import { type ContentPayload, verifyContentToken } from "./token.ts";

export const RECHECK_MS = 5000;
const CACHE_BYTES = 64 * 1024 * 1024;
/** Spike S8: what browsers send for iframes, sub-resources and media. `document` never passes. */
const ALLOWED_DEST = new Set([
  "iframe",
  "empty",
  "script",
  "style",
  "image",
  "font",
  "audio",
  "video",
  "track",
]);

/** Live previews (03): bundle files, by path, behind a token that's re-checked on every request. */
export function createContentApp(deps: Deps) {
  const { env, log, db, bucket, clock } = deps;
  const app = createApp(log);
  const host = env.contentUrl && new URL(env.contentUrl).host;
  const blobs = new BlobCache(CACHE_BYTES);
  const checks = new Map<string, { ok: boolean; at: number }>();

  const cspFor = (origins: string[], trusted: readonly string[]) =>
    env.contentUrl
      ? (() => {
          const self = env.contentUrl;
          const store = bucketOrigin(env.s3);
          const viewers = origins.join(" ");
          const safeTrusted = normalizeTrustedOrigins(trusted);
          const extra = safeTrusted.length > 0 ? ` ${safeTrusted.join(" ")}` : "";
          return [
            `default-src ${self}`,
            // WebAssembly runs, so players like Rive's work. `eval` and `new Function` still don't.
            `script-src ${self} 'unsafe-inline' 'wasm-unsafe-eval'`,
            `style-src ${self} 'unsafe-inline'`,
            `font-src ${self}`,
            `img-src ${self} data: blob: ${store}${extra}`,
            `media-src ${self} blob: ${store}${extra}`,
            `connect-src ${self}${extra}`,
            `frame-ancestors ${viewers}`,
            "base-uri 'none'",
            "form-action 'none'",
            "sandbox allow-scripts",
          ].join("; ");
        })()
      : "";

  app.use(async (c, next) => {
    await next();
    const [origins, currentOrg] = await Promise.all([deps.origins(), findOrg(db)]);
    const csp = cspFor(origins, currentOrg?.settings.trustedOrigins ?? []); // Includes the home domain, which isn't in the environment.
    c.header("Access-Control-Allow-Origin", "*");
    if (csp) c.header("Content-Security-Policy", csp);
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
  });

  app.get("/_a/anchor.js", (c) =>
    c.body(anchorScript, 200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
    }),
  );

  /** The token proves who; this proves they still may (04). Cached at most 5 seconds. */
  async function stillAllowed(token: string, payload: ContentPayload): Promise<boolean> {
    const now = clock.now().getTime();
    const cached = checks.get(token);
    if (cached && now - cached.at < RECHECK_MS) return cached.ok;

    const artifact = await findArtifact(deps, await orgIdOf(deps), payload.a);
    let ok = false;
    if (artifact) {
      const [version] = await db
        .select({ n: versions.n })
        .from(versions)
        .where(and(eq(versions.artifactId, payload.a), eq(versions.n, payload.v), isNull(versions.deletedAt)))
        .limit(1);
      const caller = await currentCaller(payload);
      ok = version !== undefined && caller !== null && can(caller, "artifact.read", artifact);
    }
    if (checks.size > 10_000) checks.clear();
    checks.set(token, { ok, at: now });
    return ok;
  }

  async function currentCaller(payload: ContentPayload): Promise<Caller | null> {
    if (payload.c.kind === "guest") {
      const org = await findOrg(db);
      return org ? guestCaller(deps, org, payload.c.id) : null;
    }
    const [person] = await db
      .select()
      .from(people)
      .where(and(eq(people.id, payload.c.id), isNull(people.removedAt)))
      .limit(1);
    if (!person) return null;
    const org = payload.c.sharedGuestId ? await findOrg(db) : null;
    const shared =
      org && payload.c.sharedGuestId ? await guestCaller(deps, org, payload.c.sharedGuestId) : null;
    return {
      kind: "person",
      sessionId: "",
      recentAuth: false,
      person: personView(person),
      sharedGuest: shared ? { id: shared.guestId, links: shared.links } : undefined,
    };
  }

  async function serveFile(c: Context, token: string, version: number, path: string) {
    const payload = verifyContentToken(env, token);
    if (!payload || payload.exp <= clock.now().getTime() || payload.v !== version) {
      throw new ApiError("forbidden", "This link expired.");
    }
    if (!(await stillAllowed(token, payload))) throw new ApiError("not_found", "Not found.");

    const [row] = await db
      .select({ files: versions.files })
      .from(versions)
      .where(and(eq(versions.artifactId, payload.a), eq(versions.n, version)))
      .limit(1);
    const files = row?.files;
    const file = files && Object.hasOwn(files, path) ? files[path] : undefined;
    if (!file) throw new ApiError("not_found", "Not found.");

    // Safari asks for byte ranges on audio and video, and won't play without them.
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("range") ?? "");
    const ranged = range !== null && (range[1] !== "" || range[2] !== "");
    // The size was proved when the version was published, so a big file needn't be loaded to know it.
    const html = isHtml(file.type);
    const pieces = !html && file.size > PIECE_BYTES;

    let body: Uint8Array | undefined;
    if (!pieces) {
      body = blobs.get(file.hash);
      if (!body) {
        const object = await bucket.get(blobKey(file.hash));
        if (!object) throw new ApiError("not_found", "Not found.");
        body = object.body;
        blobs.set(file.hash, body);
      }
    }
    if (html && body) {
      const response = await injectAnchors(new Response(body as Uint8Array<ArrayBuffer>));
      body = new Uint8Array(await response.arrayBuffer());
    }
    if (range && ranged) {
      const size = body?.length ?? file.size;
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      // "From here to the end" gets one piece, and the browser asks again for the next.
      if (pieces) end = Math.min(end, start + PIECE_BYTES - 1);
      if (start >= size || start > end) {
        return c.body(null, 416, { "Content-Range": `bytes */${size}` });
      }
      const part = body ? body.slice(start, end + 1) : await bucket.getRange(blobKey(file.hash), start, end);
      if (!part) throw new ApiError("not_found", "Not found.");
      return c.body(part as Uint8Array<ArrayBuffer>, 206, {
        "Content-Type": file.type,
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
      });
    }
    let whole: Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array> = body as Uint8Array<ArrayBuffer>;
    if (pieces) {
      const object = await bucket.open(blobKey(file.hash));
      if (!object) throw new ApiError("not_found", "Not found.");
      whole = streamed(object.pieces);
    }
    return c.body(whole, 200, {
      "Content-Type": file.type,
      "Accept-Ranges": "bytes",
      // No caching: a frame must not keep reading files after its access ends (04).
      "Cache-Control": "no-store",
    });
  }

  app.use("/t/*", async (c, next) => {
    if (c.req.header("host")?.toLowerCase() !== host) {
      throw new ApiError("misdirected", "This server doesn't answer on that host.");
    }
    // Fail closed: every browser the viewer supports sends this (03).
    const dest = c.req.header("sec-fetch-dest");
    if (!dest || !ALLOWED_DEST.has(dest)) {
      throw new ApiError("forbidden", "Live previews only open inside the viewer.");
    }
    await next();
  });

  /** The token and access checks every path shares; returns the caller as they are now. */
  async function authorize(token: string, version: number) {
    const payload = verifyContentToken(env, token);
    if (!payload || payload.exp <= clock.now().getTime() || payload.v !== version) {
      throw new ApiError("forbidden", "This link expired.");
    }
    if (!(await stillAllowed(token, payload))) throw new ApiError("not_found", "Not found.");
    const caller = await currentCaller(payload);
    if (!caller) throw new ApiError("not_found", "Not found.");
    return { payload, caller };
  }

  app.all("/t/:token/:version/api/*", async (c) => {
    const match = /^v(\d+)$/.exec(c.req.param("version"));
    if (!match) throw new ApiError("not_found", "Not found.");
    const prefix = `/t/${c.req.param("token")}/${c.req.param("version")}/api/`;
    const { payload, caller } = await authorize(c.req.param("token"), Number(match[1]));
    if (c.req.method === "OPTIONS") return corsPreflight();
    const response = await runBackend(
      c,
      deps,
      deps.sandbox,
      payload,
      caller,
      c.req.path.slice(prefix.length),
    );
    return response.body && isHtml(response.headers.get("Content-Type")) ? injectAnchors(response) : response;
  });

  app.get("/t/:token/:version/*", async (c) => {
    const match = /^v(\d+)$/.exec(c.req.param("version"));
    if (!match) throw new ApiError("not_found", "Not found.");
    const prefix = `/t/${c.req.param("token")}/${c.req.param("version")}/`;
    let path: string;
    try {
      path = decodeURIComponent(c.req.path.slice(prefix.length));
    } catch {
      throw new ApiError("not_found", "Not found.");
    }
    return serveFile(c, c.req.param("token"), Number(match[1]), path);
  });

  app.all("/t/*", () => {
    throw new ApiError("not_found", "Not found.");
  });

  return app;
}

/** A body that reads its next piece only once the reader has taken the last, and stops when they leave. */
function streamed(pieces: AsyncGenerator<Uint8Array>) {
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await pieces.next();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      async cancel() {
        await pieces.return(undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

async function orgIdOf(deps: Deps) {
  const org = await findOrg(deps.db);
  if (!org) throw new ApiError("not_found", "Not found.");
  return org.id;
}
