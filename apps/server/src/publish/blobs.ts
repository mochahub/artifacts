import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { inTx, type Tx } from "../db/index.ts";
import { lockBlobs } from "../db/locks.ts";
import { blobs } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { ApiError } from "../http/errors.ts";
import { blobKey } from "../layout.ts";
import { mapLimit } from "../map-limit.ts";
import { PreconditionFailed } from "../s3.ts";

export const IMMUTABLE = "public, max-age=31536000, immutable";
const sha256 = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");

export async function knownBlobs(deps: Deps, orgId: string, hashes: string[]): Promise<Map<string, number>> {
  const known = new Map<string, number>();
  for (let i = 0; i < hashes.length; i += 1000) {
    const rows = await deps.db
      .select({ hash: blobs.hash, size: blobs.size })
      .from(blobs)
      .where(and(eq(blobs.orgId, orgId), inArray(blobs.hash, hashes.slice(i, i + 1000))));
    for (const row of rows) known.set(row.hash, row.size);
  }
  return known;
}

type Stored = { hash: string; size: number; etag: string };
const byHash = (a: { hash: string }, b: { hash: string }) => (a.hash < b.hash ? -1 : 1);

/** One order for everyone, so two transactions recording the same files never wait for each other. */
async function insertRows(tx: Tx, orgId: string, files: { hash: string; size: number }[], verifiedAt: Date) {
  const rows = files.map(({ hash, size }) => ({ orgId, hash, size, verifiedAt })).sort(byHash);
  for (let i = 0; i < rows.length; i += 1000) {
    await tx
      .insert(blobs)
      .values(rows.slice(i, i + 1000))
      .onConflictDoNothing();
  }
}

/**
 * Records files as stored, and answers the hashes it couldn't: a row promises that the object is there and
 * holds those bytes. Clean-up may have deleted one since it was read, and can't once this has the lock, so
 * each object is looked at again under it.
 */
async function record(deps: Deps, orgId: string, files: Stored[]): Promise<string[]> {
  if (files.length === 0) return [];
  return deps.db.transaction(async (tx) => {
    await lockBlobs(tx, "shared");
    const same = await mapLimit(
      files,
      32,
      async ({ hash, etag }) => (await deps.bucket.head(blobKey(hash)))?.etag === etag,
    );
    await insertRows(
      tx,
      orgId,
      files.filter((_, i) => same[i]),
      deps.clock.now(),
    );
    return files.filter((_, i) => !same[i]).map((file) => file.hash);
  });
}

/** What an object holds, read in pieces: a publish may bring six big files at once. */
async function digest(deps: Deps, hash: string) {
  const object = await deps.bucket.open(blobKey(hash));
  if (!object) return null;
  const sum = createHash("sha256");
  let size = 0;
  try {
    for await (const piece of object.pieces) {
      sum.update(piece);
      size += piece.length;
    }
  } catch (error) {
    if (error instanceof PreconditionFailed)
      throw new ApiError("conflict", `File ${hash} changed during this publish. Publish again.`);
    throw error;
  }
  return { sha256: sum.digest("hex"), size, etag: object.etag };
}

/**
 * Proves every hash: known ones by their row, the rest by downloading and hashing them (05). The
 * bucket can't be taken at its word, because anyone with a presigned PUT chose what went there.
 * A size of null means the caller didn't declare one.
 */
export async function verifyBlobs(deps: Deps, orgId: string, wanted: Map<string, number | null>) {
  const hashes = [...wanted.keys()];
  const known = await knownBlobs(deps, orgId, hashes);
  const unverified = hashes.filter((hash) => !known.has(hash));
  const checkSize = (hash: string, size: number) => {
    const declared = wanted.get(hash) ?? null;
    if (declared !== null && size !== declared)
      throw new ApiError("invalid", `File ${hash} has size ${size}, not ${declared}.`);
  };

  for (const [hash, size] of known) checkSize(hash, size);
  const proved = await mapLimit(unverified, 6, async (hash) => {
    const object = await digest(deps, hash);
    if (!object) throw new ApiError("invalid", `File ${hash} was never uploaded.`);
    if (object.sha256 !== hash) {
      // Only the bytes just read, so the file can be sent again: the right ones may be there by now.
      await deps.bucket.delete(blobKey(hash), { ifMatch: object.etag }).catch((error) => {
        if (!(error instanceof PreconditionFailed)) throw error;
      });
      throw new ApiError("invalid", `File ${hash} doesn't match what was uploaded.`);
    }
    // Bytes that match their hash are never deleted, whatever size this caller gave: another commit may
    // already count on them.
    checkSize(hash, object.size);
    return { hash, size: object.size, etag: object.etag };
  });
  if ((await record(deps, orgId, proved)).length > 0) throw cleanedUp();
}

/** Clean-up took a file this publish was going to use. Publishing again uploads it. */
export const cleanedUp = () =>
  new ApiError("conflict", "A file was cleaned up during this publish. Publish again.");

type Body = { body: Uint8Array; type: string };

/** Stores bytes the server made itself, such as re-sanitized article HTML. */
export async function putBlob(deps: Deps, orgId: string, body: Uint8Array, contentType: string) {
  const hash = sha256(body);
  if ((await knownBlobs(deps, orgId, [hash])).has(hash)) return hash;
  // Stored before the transaction, so the upload doesn't keep a connection.
  const { etag } = await deps.bucket.put(blobKey(hash), body, { contentType, cacheControl: IMMUTABLE });
  const gone = await record(deps, orgId, [{ hash, size: body.length, etag }]);
  if (gone.length > 0)
    await deps.db.transaction((tx) => putBlobsIn(deps, tx, orgId, [{ body, type: contentType }]));
  return hash;
}

/**
 * The same for a transaction that makes a version from them, such as a checkpoint. From here to its commit
 * clean-up deletes nothing, so a file that was already stored stays until the version names it. Answers the
 * hashes in the order given.
 */
export async function putBlobsIn(deps: Deps, tx: Tx, orgId: string, files: Body[]): Promise<string[]> {
  await lockBlobs(tx, "shared");
  const made = files.map((file) => ({ ...file, hash: sha256(file.body), size: file.body.length }));
  const known = await knownBlobs(
    inTx(deps, tx),
    orgId,
    made.map((file) => file.hash),
  );
  const fresh = made.filter((file) => !known.has(file.hash));
  for (const { hash, body, type } of fresh)
    await deps.bucket.put(blobKey(hash), body, { contentType: type, cacheControl: IMMUTABLE });
  await insertRows(tx, orgId, fresh, deps.clock.now());
  return made.map((file) => file.hash);
}
