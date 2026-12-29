import { sql } from "drizzle-orm";
import type { Tx } from "./index.ts";

const SETUP = 7_316_002;
const OWNERS = 7_316_003;
const JOBS = 7_316_004;
const BLOBS = 7_316_006;

/**
 * An artifact's locks. `content` is publish, restore, archive, delete and purge, so nothing changes under
 * a publish in progress (03). `threads` hands out thread numbers, which are per artifact and never reused.
 */
const ARTIFACT = { content: 0, threads: 1 } as const;

export const lockArtifact = (tx: Tx, artifactId: string, purpose: keyof typeof ARTIFACT) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${artifactId}, ${sql.raw(String(ARTIFACT[purpose]))}))`,
  );

/**
 * Clean-up against everyone who counts on a stored file (05, "Clean-up"). Recording a blob, or making a
 * version that names one, holds it `shared` until the commit. Clean-up holds it `exclusive`, and nothing
 * else, while it checks what is used and deletes the rest.
 *
 * It comes after an artifact's `content` and `threads` locks, and before any row that other artifacts'
 * transactions write, such as the project's. So whoever waits for clean-up holds up only its own artifact,
 * never someone that clean-up is itself waiting for.
 */
export const lockBlobs = (tx: Tx, mode: "shared" | "exclusive") =>
  tx.execute(
    mode === "shared"
      ? sql`select pg_advisory_xact_lock_shared(${BLOBS})`
      : sql`select pg_advisory_xact_lock(${BLOBS})`,
  );

/** Two claims at once must not both create an organization. */
export const lockSetup = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(${SETUP})`);

/** Changes to who is an owner, so the last one can't be removed by two requests at once. */
export const lockOwners = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(${OWNERS})`);

/** The daily jobs: whichever replica gets this runs them, and the others skip the day. */
export async function tryLockJobs(tx: Tx): Promise<boolean> {
  const [row] = (await tx.execute(sql`select pg_try_advisory_xact_lock(${JOBS}) as locked`)) as unknown as {
    locked: boolean;
  }[];
  return row?.locked ?? false;
}

/** The retired librarian's rows (02), against an older server that still writes them. */
export const lockLibrarian = (tx: Tx, orgId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${orgId}, 7316005))`);
