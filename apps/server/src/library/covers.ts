import { type PageCover, PROTOTYPE_COVER } from "@artifacts/schema";
import { firstArticleImage } from "@artifacts/schema/article";
import { and, eq, isNull, sql } from "drizzle-orm";
import sharp from "sharp";
import { inTx } from "../db/index.ts";
import { lockBlobs } from "../db/locks.ts";
import { artifacts, frames, pages, versions } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { ApiError } from "../http/errors.ts";
import { blobKey } from "../layout.ts";
import { mapLimit } from "../map-limit.ts";
import { knownBlobs, putBlob } from "../publish/blobs.ts";

const ARTICLE_SIDE = 640;
const ARTICLE_MIN_SIDE = 200;
const ARTICLE_MAX_BYTES = 16 * 1024 * 1024;

export async function articleCover(
  deps: Deps,
  orgId: string,
  html: string,
  uses: (hash: string) => boolean | Promise<boolean>,
): Promise<PageCover | null> {
  const source = firstArticleImage(html);
  if (!source || !(await uses(source))) return null;
  const key = blobKey(source);
  const head = await deps.bucket.head(key);
  if (!head || head.size > ARTICLE_MAX_BYTES) return null;
  const object = await deps.bucket.get(key);
  if (!object || object.body.length === 0 || object.body.length > ARTICLE_MAX_BYTES) return null;
  // Any decode failure means "no usable image", so the backfill records null instead of retrying forever.
  const thumbnail = await (async () => {
    const image = sharp(object.body, { limitInputPixels: 32_000_000 });
    const { width = 0, height = 0 } = await image.metadata();
    // Badges and thin rules make poor covers; the text cover reads better.
    if (Math.min(width, height) < ARTICLE_MIN_SIDE) return null;
    return image
      .autoOrient()
      .resize(ARTICLE_SIDE, ARTICLE_SIDE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
  })().catch(() => null);
  if (!thumbnail) return null;
  const { data, info } = thumbnail;
  const hash = await putBlob(deps, orgId, data, "image/webp");
  return { hash, width: info.width, height: info.height };
}

export async function checkPrototypeCover(bytes: Uint8Array) {
  const { width, height, maxBytes } = PROTOTYPE_COVER;
  if (bytes.length > maxBytes) throw new ApiError("too_large", "The cover is too big.", { limit: maxBytes });
  const header = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 12));
  if (header.toString("ascii", 0, 4) !== "RIFF" || header.toString("ascii", 8, 12) !== "WEBP") {
    throw new ApiError("invalid", "A prototype cover must be WebP.");
  }
  const image = sharp(bytes, { limitInputPixels: width * height, failOn: "warning" });
  const meta = await image.metadata().catch(() => null);
  if (meta?.format !== "webp" || meta.width !== width || meta.height !== height || (meta.pages ?? 1) > 1) {
    throw new ApiError("invalid", `A prototype cover needs one ${width} × ${height} WebP image.`);
  }
  // Metadata alone can succeed on truncated output.
  await image
    .raw()
    .toBuffer()
    .catch(() => {
      throw new ApiError("invalid", "The cover image couldn't be read.");
    });
}

/** Each batch fills only missing metadata on live heads. Null records that there was no usable image. */
export async function backfillArticleCovers(deps: Deps) {
  const candidates = await deps.db
    .select({
      id: pages.id,
      meta: pages.meta,
      orgId: pages.orgId,
      versionId: versions.id,
      files: versions.files,
    })
    .from(pages)
    .innerJoin(versions, eq(versions.id, pages.versionId))
    .innerJoin(artifacts, eq(artifacts.id, versions.artifactId))
    .where(
      and(
        eq(pages.kind, "article"),
        eq(versions.n, artifacts.latestVersion),
        isNull(versions.deletedAt),
        isNull(artifacts.deletedAt),
        sql`not (${pages.meta} ? 'cover')`,
      ),
    )
    .orderBy(pages.id)
    .limit(32);

  await mapLimit(candidates, 2, async ({ id, orgId, versionId, meta, files }) => {
    try {
      const article = meta.htmlHash ? await deps.bucket.get(blobKey(meta.htmlHash)) : null;
      const cover = article
        ? await articleCover(deps, orgId, new TextDecoder().decode(article.body), async (hash) => {
            if (Object.values(files).some((file) => file.hash === hash)) return true;
            const [frame] = await deps.db
              .select({ id: frames.id })
              .from(frames)
              .where(and(eq(frames.versionId, versionId), sql`${frames.renders}->>'2x' = ${hash}`))
              .limit(1);
            return Boolean(frame);
          })
        : null;
      await deps.db.transaction(async (tx) => {
        // Clean-up may have taken the cover since: nothing named it yet. The next run makes it again.
        await lockBlobs(tx, "shared");
        if (cover && !(await knownBlobs(inTx(deps, tx), orgId, [cover.hash])).has(cover.hash)) return;
        await tx
          .update(pages)
          .set({ meta: sql`${pages.meta} || ${JSON.stringify({ cover })}::jsonb` })
          .where(and(eq(pages.id, id), sql`not (${pages.meta} ? 'cover')`));
      });
    } catch (error) {
      deps.log.warn("couldn't backfill article cover", { pageId: id, error: String(error) });
    }
  });
}
