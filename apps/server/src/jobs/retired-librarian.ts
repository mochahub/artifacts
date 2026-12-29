import { and, eq, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import { lockLibrarian } from "../db/locks.ts";
import {
  librarianAttempts,
  librarianConfig,
  librarianEvents,
  librarianInbox,
  librarianMonths,
  librarianReceipts,
  librarianRuns,
  tokens,
} from "../db/schema.ts";
import type { Deps } from "../deps.ts";

// The librarian is gone. Its tables (02) stay for one release, for the server being replaced
// and any rollback, so what it stored still has to be cleared on time. A later release drops both.

const DAY = 86_400_000;
const filesOf = (orgId: string, inboxId = "") => `librarian/${orgId}/${inboxId && `${inboxId}/`}`;

/** Its files first, then the row: a delete that fails leaves the row due, so the next pass tries again. */
async function clearSubmission(
  deps: Deps,
  item: { id: string; orgId: string },
  still: (row: typeof librarianInbox.$inferSelect) => boolean,
) {
  await deps.bucket.deletePrefix(filesOf(item.orgId, item.id));
  await deps.db.transaction(async (tx) => {
    await lockLibrarian(tx, item.orgId);
    const [row] = await tx.select().from(librarianInbox).where(eq(librarianInbox.id, item.id));
    if (!row || !still(row)) return;
    await tx
      .update(librarianInbox)
      .set({ input: null, note: null, quarantineKey: null })
      .where(eq(librarianInbox.id, item.id));
  });
}

/** The daily pass: submissions past their week or already imported, stray uploads, and old run details. */
export async function retainLibrarian(deps: Deps): Promise<void> {
  const now = deps.clock.now();
  const week = now.getTime() - 7 * DAY;
  for (const { orgId } of await deps.db.select({ orgId: librarianConfig.orgId }).from(librarianConfig)) {
    for await (const objects of deps.bucket.listAll(filesOf(orgId))) {
      for (const object of objects) {
        if (object.updatedAt.getTime() < week) await deps.bucket.delete(object.key);
      }
    }
  }
  const due = await deps.db
    .select({ id: librarianInbox.id, orgId: librarianInbox.orgId })
    .from(librarianInbox)
    .where(or(lt(librarianInbox.rawExpiresAt, now), isNotNull(librarianInbox.sourceArtifactId)));
  for (const item of due) {
    await clearSubmission(deps, item, (row) => row.rawExpiresAt < now || row.sourceArtifactId !== null);
  }

  const old = await deps.db
    .select({ id: librarianRuns.id })
    .from(librarianRuns)
    .where(
      and(
        isNotNull(librarianRuns.finishedAt),
        lt(librarianRuns.finishedAt, new Date(now.getTime() - 90 * DAY)),
        sql`${librarianRuns.state} <> 'running'`,
      ),
    );
  // The runs themselves stay: submissions and proposals refer to them.
  for (const { id } of old) {
    await deps.db.transaction(async (tx) => {
      await tx.delete(librarianReceipts).where(eq(librarianReceipts.runId, id));
      await tx.delete(librarianEvents).where(eq(librarianEvents.runId, id));
      await tx.delete(librarianAttempts).where(eq(librarianAttempts.runId, id));
    });
  }
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 12, 1)).toISOString().slice(0, 7);
  await deps.db
    .delete(librarianMonths)
    .where(
      and(
        lt(librarianMonths.month, month),
        eq(librarianMonths.reserved, 0n),
        sql`not exists (select 1 from librarian_runs r where r.org_id = ${librarianMonths.orgId} and r.month = ${librarianMonths.month} and r.state = 'running')`,
      ),
    );
}

/**
 * After someone is removed: what they or their tokens submitted never starts, and is cleared. Cancelled and
 * made due first, in one step, so if a delete then fails, the daily pass only has the clearing left to do.
 */
export async function purgeSubmittedSources(deps: Deps, orgId: string, personId: string): Promise<void> {
  const owned = await deps.db
    .select({ id: tokens.id })
    .from(tokens)
    .where(and(eq(tokens.orgId, orgId), eq(tokens.createdBy, personId)));
  const mine = and(
    eq(librarianInbox.orgId, orgId),
    inArray(librarianInbox.submittedBy, [personId, ...owned.map((token) => token.id)]),
  );
  const now = deps.clock.now();
  const rows = await deps.db.transaction(async (tx) => {
    await lockLibrarian(tx, orgId);
    // An older server checks the status before every step, so this also stops a run it still has. The run
    // and what it reserved are left for that server to settle.
    await tx
      .update(librarianInbox)
      .set({ status: "cancelled", updatedAt: now })
      .where(and(mine, inArray(librarianInbox.status, ["queued", "extracting", "ready", "running"])));
    return tx
      .update(librarianInbox)
      .set({ rawExpiresAt: now })
      .where(mine)
      .returning({ id: librarianInbox.id, orgId: librarianInbox.orgId });
  });
  for (const row of rows) await clearSubmission(deps, row, () => true);
}
