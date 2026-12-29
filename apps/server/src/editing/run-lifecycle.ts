import { and, eq, inArray, lt, sql } from "drizzle-orm";
import type { Tx } from "../db/index.ts";
import { deliveries, editRuns } from "../db/schema.ts";
import { type After, cancelJobsOn, openJob, settleRunJob } from "../deliveries/jobs.ts";
import type { Deps } from "../deps.ts";

export const lockRuns = (tx: Tx, artifactId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${artifactId}, 7))`);

export function notifyRun(
  deps: Deps,
  row: Pick<typeof editRuns.$inferSelect, "artifactId" | "id" | "status">,
) {
  deps.docs?.notify(row.artifactId, "c", { t: "run", id: row.id, status: row.status });
}

/** Job-to-run transitions lock the delivery row first. Take the same lock before writing the run. */
export async function lockRunJobs(tx: Tx, artifactId: string, runIds: string[]) {
  await tx
    .select({ id: deliveries.id })
    .from(deliveries)
    .where(
      and(
        eq(deliveries.artifactId, artifactId),
        eq(deliveries.kind, "delegate"),
        inArray(sql<string>`${deliveries.job}->>'run'`, runIds),
        openJob,
      ),
    )
    .for("update");
}

/** Retire or expire runs, or stop all work on a page going away. The caller holds `threads`. */
export async function stopArtifactRuns(
  deps: Deps,
  tx: Tx,
  artifactId: string,
  reason: "retired" | "unavailable" | "expired",
  after: After,
  now = deps.clock.now(),
) {
  if (reason === "unavailable") await cancelJobsOn(deps, tx, artifactId, after);
  const active = and(
    eq(editRuns.artifactId, artifactId),
    eq(editRuns.status, "active"),
    reason === "expired" ? lt(editRuns.expiresAt, now) : undefined,
  );
  const rows = await tx.select({ id: editRuns.id }).from(editRuns).where(active);
  if (rows.length === 0) return [];

  if (reason !== "unavailable")
    await lockRunJobs(
      tx,
      artifactId,
      rows.map(({ id }) => id),
    );
  await lockRuns(tx, artifactId);
  const status = reason === "expired" ? "expired" : "cancelled";
  const stopped = await tx
    .update(editRuns)
    .set({ status, finishedAt: now })
    .where(active)
    .returning({ id: editRuns.id, artifactId: editRuns.artifactId });
  for (const row of stopped) {
    if (reason !== "unavailable")
      await settleRunJob(deps, tx, row.id, status === "expired" ? "stopped" : "cancelled", after);
    after.push(() => notifyRun(deps, { ...row, status }));
  }
  return stopped;
}
