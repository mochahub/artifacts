import type { ContentToken } from "@artifacts/schema";
import { ContentTokenRequest, HOUR_MS, KEY_PATTERN, PROTOTYPE_COVER, SHA256_HEX } from "@artifacts/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { toResource } from "../auth/access.ts";
import { can } from "../auth/can.ts";
import { signContentToken } from "../content/token.ts";
import { lockArtifact } from "../db/locks.ts";
import { artifacts, pages, versions } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { parseBody, readLimited } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { artifactParam } from "../http/resources.ts";
import { type Routes, requireCan } from "../http/routes.ts";
import { blobKey } from "../layout.ts";
import { checkPrototypeCover } from "../library/covers.ts";
import { NamedFiles } from "../library/named-files.ts";
import { putBlobsIn } from "../publish/blobs.ts";
import { findSourceOriginal, ORIGINAL_CONTENT_TYPE } from "../wiki/originals.ts";

const CONTENT_TOKEN_MS = 2 * HOUR_MS;
const IMAGE = /^image\//;
/** A picture bigger than this goes by the redirect, rather than through the app's memory. */
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;

export function fileRoutes(routes: Routes, deps: Deps) {
  const { db, env, clock, bucket } = deps;
  const artifact = artifactParam(deps);
  const named = new NamedFiles(db);

  routes.get("/api/artifacts/:id/r/:hash", { action: "artifact.read", resource: artifact }, async (c) => {
    const hash = c.req.param("hash") as string;
    // Only hashes a live version of this artifact uses, or any artifact's file could be read by hash.
    if (!SHA256_HEX.test(hash) || !(await named.has(c.var.resource.row, hash)))
      throw new ApiError("not_found", "Not found.");
    // Source originals always download as octet-stream, even if the same bytes were stored under another type.
    if (c.var.resource.inWiki) {
      const [latest] = await db
        .select({ files: versions.files, wiki: versions.wiki })
        .from(versions)
        .where(
          and(
            eq(versions.artifactId, c.var.resource.id),
            eq(versions.n, c.var.resource.row.latestVersion),
            isNull(versions.deletedAt),
          ),
        )
        .limit(1);
      const original = latest?.wiki?.role === "source" ? findSourceOriginal(latest.files) : null;
      if (original?.file.hash === hash) {
        return c.redirect(
          await bucket.presignGet(blobKey(hash), {
            responseContentType: ORIGINAL_CONTENT_TYPE,
            responseContentDisposition: `attachment; filename="${original.name}"`,
          }),
          302,
        );
      }
    }
    // The service worker can't read a bucket's answer without CORS, so it asks for the bytes (06).
    if (c.req.query("via") === "app") {
      // This is the viewer's own origin, and a publisher chooses every file's type. So only pictures come
      // out this way, and as a download that can't be opened as a page; anything else gets the redirect.
      const picture = await bucket.getIf(
        blobKey(hash),
        ({ contentType, size }) => IMAGE.test(contentType ?? "") && size <= MAX_IMAGE_BYTES,
      );
      if (picture)
        return new Response(picture.body, {
          headers: {
            "Content-Type": picture.contentType as string,
            "Content-Disposition": "attachment",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=86400",
          },
        });
    }
    // A publisher chose the type, and this link is on the viewer's domain: opened, it downloads, never runs.
    // Pictures and media in a page show all the same.
    return c.redirect(
      await bucket.presignGet(blobKey(hash), { responseContentDisposition: "attachment" }),
      302,
    );
  });

  routes.put(
    "/api/artifacts/:id/v/:n/cover/:pageKey",
    { action: "artifact.cover", resource: artifact },
    async (c) => {
      const { id, orgId } = c.var.resource.row;
      const n = Number(c.req.param("n"));
      const pageKey = c.req.param("pageKey") ?? "";
      const notFound = () => new ApiError("not_found", "No published prototype at that version and page.");
      if (!Number.isInteger(n) || n < 1 || n > 2_147_483_647 || !KEY_PATTERN.test(pageKey)) throw notFound();
      const bytes = await readLimited(c.req.raw, PROTOTYPE_COVER.maxBytes);
      await checkPrototypeCover(bytes);
      const { width, height } = PROTOTYPE_COVER;
      const cover = await db.transaction(async (tx) => {
        await lockArtifact(tx, id, "content");
        const [row] = await tx.select().from(artifacts).where(eq(artifacts.id, id));
        if (!row) throw notFound();
        requireCan(c.var.caller, "artifact.cover", await toResource({ db: tx }, row));
        const [version] = await tx
          .select({ id: versions.id })
          .from(versions)
          .where(and(eq(versions.artifactId, id), eq(versions.n, n), isNull(versions.deletedAt)));
        if (!version) throw notFound();
        // In here, so clean-up can't take it before the page names it (05).
        const [hash] = await putBlobsIn(deps, tx, orgId, [{ body: bytes, type: "image/webp" }]);
        const cover = { hash: hash as string, width, height };
        const [changed] = await tx
          .update(pages)
          .set({ meta: sql`${pages.meta} || ${JSON.stringify({ cover })}::jsonb` })
          .where(
            and(eq(pages.versionId, version.id), eq(pages.pageKey, pageKey), eq(pages.kind, "prototype")),
          )
          .returning({ id: pages.id });
        if (!changed) throw notFound();
        return cover;
      });
      return c.json(cover);
    },
  );

  routes.get(
    "/api/artifacts/:id/v/:n/article/:pageKey",
    { action: "artifact.read", resource: artifact },
    async (c) => {
      const n = Number(c.req.param("n"));
      const [row] = Number.isInteger(n)
        ? await db
            .select({ meta: pages.meta })
            .from(pages)
            .innerJoin(versions, eq(versions.id, pages.versionId))
            .where(
              and(
                eq(versions.artifactId, c.req.param("id") as string),
                eq(versions.n, n),
                isNull(versions.deletedAt),
                eq(pages.pageKey, c.req.param("pageKey") as string),
                eq(pages.kind, "article"),
              ),
            )
            .limit(1)
        : [];
      const hash = row?.meta.htmlHash;
      const object = hash ? await bucket.get(blobKey(hash)) : null;
      if (!object) throw new ApiError("not_found", "Not found.");
      // Never rendered on the viewer's origin, even if someone opens this URL directly (03).
      return new Response(object.body, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": "attachment",
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
  );

  routes.post(
    "/api/artifacts/:id/content-token",
    { action: "artifact.read", resource: artifact },
    async (c) => {
      if (!env.contentUrl) throw new ApiError("conflict", "Live previews aren't set up on this deployment.");
      const { version } = await parseBody(c, ContentTokenRequest);
      const { caller, resource } = c.var;
      const { id } = resource;
      const [row] = await db
        .select({ n: versions.n })
        .from(versions)
        .where(and(eq(versions.artifactId, id), eq(versions.n, version), isNull(versions.deletedAt)))
        .limit(1);
      if (!row) throw new ApiError("not_found", "Not found.");

      let who: { kind: "person" | "guest"; id: string; name: string };
      if (caller.kind === "person") who = { kind: "person", id: caller.person.id, name: caller.person.name };
      else if (caller.kind === "guest") {
        const link = caller.links.find((entry) => entry.artifactId === id && entry.active);
        if (!link) throw new ApiError("not_found", "Not found.");
        who = { kind: "guest", id: caller.guestId, name: link.name };
      } else throw new ApiError("forbidden", "Live previews are for people in a browser.");

      const exp = clock.now().getTime() + CONTENT_TOKEN_MS;
      const token = signContentToken(env, {
        a: id,
        v: version,
        c: {
          ...who,
          sharedGuestId: caller.kind === "person" ? caller.sharedGuest?.id : undefined,
          canComment: can(caller, "artifact.comment", resource),
          isPublisher: who.kind === "person" && resource.publisherId === who.id,
        },
        exp,
      });
      return c.json({
        base: `${env.contentUrl}/t/${token}/v${version}/`,
        expiresAt: new Date(exp).toISOString(),
      } satisfies ContentToken);
    },
  );
}
