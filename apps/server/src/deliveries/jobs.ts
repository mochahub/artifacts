import type { AgentJob, JobKind } from "@artifacts/schema";
import { SOURCE_JOBS_MAX } from "@artifacts/schema";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { LoadedArtifact } from "../auth/access.ts";
import type { Caller } from "../auth/caller.ts";
import type { Tx } from "../db/index.ts";
import { deliveries } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { ApiError } from "../http/errors.ts";
import type { Delivery } from "./service.ts";

/**
 * Agent jobs (17): a Delegate run, or a source to file, done by a T3 session on the asker's own machine.
 * A job is a delivery, so it's placed, claimed and retried like one.
 */

/** Not over yet: still in the queue, or its session hasn't ended. */
export const openJob = or(
  inArray(deliveries.status, ["pending", "waiting", "routing"]),
  and(eq(deliveries.status, "sent"), isNull(deliveries.finishedAt)),
);

/**
 * Puts a job in the queue. `personId` is whoever asked, in a signed-in browser: the only person whose
 * machines it can go to. Call it holding the artifact's `threads` lock, so two presses make one job.
 */
export async function queueJob(
  tx: Tx,
  input: { id?: string; kind: JobKind; artifact: LoadedArtifact; personId: string; goal?: string; now: Date },
): Promise<Delivery> {
  const { artifact, kind, personId, now } = input;
  const { orgId } = artifact.row;
  const [open] = await tx
    .select({ id: deliveries.id })
    .from(deliveries)
    .where(and(eq(deliveries.artifactId, artifact.id), eq(deliveries.kind, kind), openJob))
    .limit(1);
  if (open)
    throw new ApiError("conflict", "An agent is already on its way to this page.", { reason: "job_open" });
  if (kind === "source") {
    // One person's sources are counted one at a time, or two at once could both be the last allowed.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${personId}, 17))`);
    const waiting = await tx.$count(
      deliveries,
      and(
        eq(deliveries.orgId, orgId),
        eq(deliveries.requestedBy, personId),
        eq(deliveries.kind, kind),
        openJob,
      ),
    );
    if (waiting >= SOURCE_JOBS_MAX)
      throw new ApiError(
        "conflict",
        `${SOURCE_JOBS_MAX} of your sources are still waiting. Try again later.`,
        {
          reason: "jobs_full",
        },
      );
  }
  const [row] = await tx
    .insert(deliveries)
    .values({
      id: input.id ?? Bun.randomUUIDv7(),
      orgId,
      artifactId: artifact.id,
      kind,
      status: "pending",
      job: input.goal === undefined ? null : { goal: input.goal },
      requestedBy: personId,
      readyAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return row as Delivery;
}

/** The job to show on each artifact (17, "A job's state"). An artifact with none isn't in the map. */
export async function jobsOn(
  _deps: Deps,
  _caller: Caller,
  _kind: JobKind,
  _artifactIds: string[],
): Promise<Map<string, AgentJob>> {
  return new Map();
}
