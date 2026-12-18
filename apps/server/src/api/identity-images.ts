import { CommentDelivery, HOUR_MS, type ImageChange, type Profile } from "@artifacts/schema";
import { eq, isNull, sql } from "drizzle-orm";
import sharp from "sharp";
import { guests, org, people } from "../db/schema.ts";
import { commentDelivery } from "../deliveries/service.ts";
import type { Deps } from "../deps.ts";
import { parseBody, readLimited } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { matchesEtag } from "../http/etag.ts";
import { isUuid } from "../http/params.ts";
import type { Routes } from "../http/routes.ts";
import { identityImageKey, identityImageUrl } from "../layout.ts";

const MAX_BYTES = 1024 * 1024;
const MIN_SIDE = 64;
const MAX_PIXELS = 16_000_000;
const MAX_OUTPUT_SIDE = 512;
const MEDIA_TYPE = "image/webp";

function imageFormat(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "webp";
  throw new ApiError("invalid", "Choose a PNG, JPEG or WebP image.");
}

async function readImage(request: Request, square: boolean) {
  const bytes = Buffer.from(await readLimited(request, MAX_BYTES));
  const format = imageFormat(bytes);
  const image = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: "warning" });
  try {
    const { width, height, format: decoded } = await image.metadata();
    if (decoded !== format) throw new Error("The format doesn't match.");
    if (!width || !height || width < MIN_SIDE || height < MIN_SIDE) {
      throw new ApiError("invalid", "Choose an image at least 64 × 64 pixels.");
    }
    if (square && width !== height) throw new ApiError("invalid", "Choose a square image.");
    // Decode and re-encode a single frame, which also drops EXIF and other upload metadata.
    return await image
      .autoOrient()
      .resize(MAX_OUTPUT_SIDE, MAX_OUTPUT_SIDE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 88 })
      .toBuffer();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("invalid", "That image couldn't be read or is too large to process.");
  }
}

type ImageOwner = {
  table: typeof org | typeof people | typeof guests;
  id: string;
};

export function identityImageRoutes(routes: Routes, { bucket, db, limits, log }: Deps) {
  async function change({ table, id }: ImageOwner, body: Uint8Array | null): Promise<ImageChange> {
    // Random URLs reveal neither an account id nor a hash of the incoming file.
    const version = body ? crypto.randomUUID() : null;
    const column = "logoVersion" in table ? table.logoVersion : table.pictureVersion;
    const name = sql.identifier(column.name);
    const active = table === people ? sql`and ${isNull(people.removedAt)}` : sql.empty();

    const previous = await db.transaction(async (tx) => {
      const [row] = await tx.execute<{ version: string | null }>(
        sql`select ${name} as version from ${table} where id = ${id} ${active} for update`,
      );
      if (!row) throw new ApiError("not_found", "This account is unavailable.");
      if (version && body) {
        await bucket.put(identityImageKey(version), body, { contentType: MEDIA_TYPE, ifNoneMatch: "*" });
      }
      await tx.execute(sql`update ${table} set ${name} = ${version} where id = ${id}`);
      return row.version;
    });
    if (previous) {
      // The previous version is already inaccessible. A storage error mustn't undo the update.
      await bucket.delete(identityImageKey(previous)).catch((error) => {
        log.warn("couldn't remove replaced identity image", { version: previous, error: String(error) });
      });
    }
    return { url: identityImageUrl(version) ?? null };
  }

  routes.get("/api/images/:file", { public: true }, async (c) => {
    const file = c.req.param("file");
    const version = file?.endsWith(".webp") ? file.slice(0, -5) : "";
    if (!isUuid(version)) return c.notFound();
    const orgId = c.var.org.id;
    const [active] = await db.execute<{ found: boolean }>(sql`
      select (
        exists (select 1 from ${org} where ${org.id} = ${orgId} and ${org.logoVersion} = ${version})
        or exists (select 1 from ${people} where ${people.orgId} = ${orgId}
          and ${people.pictureVersion} = ${version} and ${people.removedAt} is null)
        or exists (select 1 from ${guests} where ${guests.orgId} = ${orgId}
          and ${guests.pictureVersion} = ${version})
      ) as found
    `);
    if (!active?.found) return c.notFound();
    const etag = `"${version}"`;
    const headers = {
      ETag: etag,
      "Cache-Control": "private, no-cache",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    };
    if (matchesEtag(c.req.header("if-none-match"), etag)) return c.body(null, 304, headers);
    const object = await bucket.get(identityImageKey(version));
    if (!object) return c.notFound();
    return new Response(Buffer.from(object.body), {
      headers: { ...headers, "Content-Type": MEDIA_TYPE },
    });
  });

  routes.put("/api/brand/logo", { action: "brand.apply" }, async (c) => {
    const id = c.var.org.id;
    limits.hit(`logo:${id}`, 10, HOUR_MS);
    return c.json(await change({ table: org, id }, await readImage(c.req.raw, true)));
  });
  routes.delete("/api/brand/logo", { action: "brand.apply" }, async (c) =>
    c.json(await change({ table: org, id: c.var.org.id }, null)),
  );

  routes.get("/api/profile", { action: "profile.manage" }, async (c) => {
    const caller = c.var.caller;
    const profile: Profile =
      caller.kind === "person"
        ? {
            name: caller.person.name,
            email: caller.person.email,
            pictureUrl: caller.person.pictureUrl,
            commentDelivery: await commentDelivery(db, caller.person.id),
          }
        : {
            name: caller.links.find((link) => link.active && link.name)?.name ?? "Guest",
            email: null,
            pictureUrl: caller.pictureUrl,
          };
    return c.json(profile);
  });
  routes.put("/api/profile/comment-delivery", { action: "profile.manage" }, async (c) => {
    const caller = c.var.caller;
    if (caller.kind !== "person") throw new ApiError("forbidden", "Guests' comments wait for a member.");
    const { hold, minutes } = await parseBody(c, CommentDelivery);
    await db
      .update(people)
      .set({ commentHold: hold, commentSendMinutes: minutes })
      .where(eq(people.id, caller.person.id));
    return c.json({ hold, minutes } satisfies CommentDelivery);
  });
  routes.put("/api/profile/picture", { action: "profile.manage" }, async (c) => {
    const caller = c.var.caller;
    const id = caller.kind === "person" ? caller.person.id : caller.guestId;
    limits.hit(`picture:${id}`, 10, HOUR_MS);
    return c.json(
      await change(
        { table: caller.kind === "person" ? people : guests, id },
        await readImage(c.req.raw, false),
      ),
    );
  });
  routes.delete("/api/profile/picture", { action: "profile.manage" }, async (c) => {
    const caller = c.var.caller;
    return c.json(
      await change(
        caller.kind === "person"
          ? { table: people, id: caller.person.id }
          : { table: guests, id: caller.guestId },
        null,
      ),
    );
  });
}
