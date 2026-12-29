import { RUN_MAX_MS, type Run, SUGGESTIONS_OPEN_MAX, type SuggestionStatus } from "@artifacts/schema";
import { and, asc, desc, eq, exists, inArray, lt, sql } from "drizzle-orm";
import type { LoadedArtifact } from "../auth/access.ts";
import { actorOf, agentOf, type Caller } from "../auth/caller.ts";
import { can } from "../auth/can.ts";
import { acceptBoardLocked } from "../boards/suggestions.ts";
import { inTx, type Tx } from "../db/index.ts";
import { lockArtifact } from "../db/locks.ts";
import {
  activity,
  artifacts,
  boardSuggestions,
  boardVersions,
  editDocs,
  editRuns,
  people,
  suggestions,
  versions,
} from "../db/schema.ts";
import { type After, settleRunJob } from "../deliveries/jobs.ts";
import type { Deps } from "../deps.ts";
import { ApiError } from "../http/errors.ts";
import { checkpointLocked } from "./checkpoint.ts";
import { basePolicy, ownsRun } from "./policy.ts";
import { lockRunJobs, lockRuns, notifyRun, stopArtifactRuns } from "./run-lifecycle.ts";
import { type DocLock, editability, inSavepoint, withDocLock } from "./store.ts";
import { applySuggestionLocked, logDecision } from "./suggestions.ts";

export type RunRow = typeof editRuns.$inferSelect;
type Member = Extract<Caller, { kind: "person" | "cliToken" | "orgToken" }>;

/** Rows as `Run`s, with who started them and how many suggestions each holds, in two queries. */
export async function toRuns(deps: Deps, rows: RunRow[]): Promise<Run[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [articleCounts, boardCounts, names] = await Promise.all([
    deps.db
      .select({ run: suggestions.runId, n: sql<number>`count(*)::int` })
      .from(suggestions)
      .where(inArray(suggestions.runId, ids))
      .groupBy(suggestions.runId),
    // A board run's batches count as its suggestions too (14).
    deps.db
      .select({ run: boardSuggestions.runId, n: sql<number>`count(*)::int` })
      .from(boardSuggestions)
      .where(inArray(boardSuggestions.runId, ids))
      .groupBy(boardSuggestions.runId),
    deps.db
      .select({ id: people.id, name: people.name })
      .from(people)
      .where(inArray(people.id, [...new Set(rows.map((row) => row.startedBy))])),
  ]);
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    edits: row.edits,
    goal: row.goal,
    agent: row.agent,
    startedBy: names.find((person) => person.id === row.startedBy)?.name ?? "Someone",
    startedAt: row.startedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    version: row.version,
    suggestions:
      (articleCounts.find((count) => count.run === row.id)?.n ?? 0) +
      (boardCounts.find((count) => count.run === row.id)?.n ?? 0),
  }));
}

const one = async (deps: Deps, row: RunRow) => (await toRuns(deps, [row]))[0] as Run;

/**
 * `{ document: "board", page }` for a board page's activity (14, "Search, links, metadata and activity"),
 * from its draft's kind, or from its latest version's native board before any draft exists; else empty.
 */
export async function documentContext(
  deps: Deps,
  artifact: Pick<LoadedArtifact, "id"> & { row: { latestVersion: number } },
): Promise<{ document: "board"; page: string } | Record<string, never>> {
  const [doc] = await deps.db
    .select({ kind: editDocs.kind, page: editDocs.pageKey })
    .from(editDocs)
    .where(eq(editDocs.artifactId, artifact.id))
    .limit(1);
  if (doc) return doc.kind === "board" ? { document: "board", page: doc.page } : {};
  const [board] = await deps.db
    .select({ page: boardVersions.pageKey })
    .from(boardVersions)
    .innerJoin(versions, eq(versions.id, boardVersions.versionId))
    .where(and(eq(versions.artifactId, artifact.id), eq(versions.n, artifact.row.latestVersion)))
    .limit(1);
  return board ? { document: "board", page: board.page } : {};
}

async function log(deps: Deps, artifact: LoadedArtifact, row: RunRow, kind: "run_started" | "run_finished") {
  await deps.db.insert(activity).values({
    id: Bun.randomUUIDv7(),
    orgId: artifact.row.orgId,
    artifactId: artifact.id,
    projectId: artifact.projectId,
    actorPersonId: row.decidedBy ?? row.startedBy,
    agent: row.agent,
    kind,
    payload: {
      run: row.id,
      goal: row.goal,
      status: row.status,
      version: row.version,
      ...(await documentContext(deps, artifact)),
    },
    createdAt: deps.clock.now(),
  });
}

/** The editing sweep expires runs past their time, one artifact transaction at a time. */
export async function expireRuns(deps: Deps, artifactId?: string) {
  const now = deps.clock.now();
  const due = await deps.db
    .selectDistinct({ artifactId: editRuns.artifactId })
    .from(editRuns)
    .where(
      and(
        eq(editRuns.status, "active"),
        lt(editRuns.expiresAt, now),
        artifactId ? eq(editRuns.artifactId, artifactId) : undefined,
      ),
    );
  const expired: { id: string; artifactId: string }[] = [];
  for (const { artifactId } of due) {
    const after: After = [];
    const rows = await deps.db.transaction(async (tx) => {
      await lockArtifact(tx, artifactId, "content");
      await lockArtifact(tx, artifactId, "threads");
      return stopArtifactRuns(deps, tx, artifactId, "expired", after, now);
    });
    expired.push(...rows);
    for (const tell of after) tell();
  }
  return expired;
}

/**
 * Starts a Delegate run (13, "Delegate"). Its `edits` are fixed now from the audience, so an agent can't
 * promote itself to direct edits by starting one. At most one active run per page; the partial check and
 * insert happen under the artifact's run lock, so two starts can't both win. A caller supplying its
 * own transaction holds `threads` before the claim and announces the new run after commit.
 */
export async function startRun(
  deps: Deps,
  caller: Member,
  artifact: LoadedArtifact,
  body: { goal: string; agent?: string | null },
  suppliedTx?: Tx,
): Promise<Run> {
  const agent = agentOf(caller, body.agent) ?? (body.agent?.trim() || "Claude Code");
  const after: After = [];
  const insert = async (tx: Tx) => {
    const locked = inTx(deps, tx);
    if (!suppliedTx) await lockArtifact(tx, artifact.id, "content");
    await lockArtifact(tx, artifact.id, "threads");
    const [row] = await tx.select().from(artifacts).where(eq(artifacts.id, artifact.id));
    if (!row) throw new ApiError("not_found", "No such artifact.");
    const current = { ...artifact, row };
    const state = await editability(locked, current);
    if (!state.editable)
      throw new ApiError("conflict", "This page can't be edited here.", {
        reason: "not_editable",
        editable: state.reason,
      });
    const now = deps.clock.now();
    await stopArtifactRuns(deps, tx, artifact.id, "expired", after, now);
    await lockRuns(tx, artifact.id);
    const [active] = await tx
      .select({ id: editRuns.id })
      .from(editRuns)
      .where(and(eq(editRuns.artifactId, artifact.id), eq(editRuns.status, "active")))
      .limit(1);
    if (active)
      throw new ApiError("conflict", "An agent is already working on this page.", { reason: "run_active" });
    const base = await basePolicy(locked, caller, current);
    const [made] = await tx
      .insert(editRuns)
      .values({
        id: Bun.randomUUIDv7(),
        orgId: artifact.row.orgId,
        artifactId: artifact.id,
        status: "active",
        edits: base.edits === "direct" ? "direct" : "suggestion",
        goal: body.goal,
        agent,
        startedBy: actorOf(caller),
        tokenId: caller.kind === "person" ? null : caller.tokenId,
        startedAt: now,
        expiresAt: new Date(now.getTime() + RUN_MAX_MS),
      })
      .returning();
    const run = made as RunRow;
    await log(locked, current, run, "run_started");
    after.push(() => notifyRun(deps, run));
    return one(locked, run);
  };
  if (suppliedTx) return insert(suppliedTx);
  const run = await deps.db.transaction(insert);
  for (const tell of after) tell();
  return run;
}

export async function findRun(deps: Deps, orgId: string, id: string) {
  const [row] = await deps.db
    .select()
    .from(editRuns)
    .where(and(eq(editRuns.orgId, orgId), eq(editRuns.id, id)))
    .limit(1);
  return row ?? null;
}

const notActive = () => new ApiError("conflict", "That run isn't active.", { reason: "run_active" });

type RunEnd = "finished" | "cancelled" | "accepted" | "rejected";

/** A terminal run, its job and any edits it finishes commit together. */
async function endRun(
  deps: Deps,
  artifact: LoadedArtifact,
  id: string,
  status: RunEnd,
  decidedBy?: string | null,
  apply?: (lock: DocLock, locked: Deps, run: RunRow) => Promise<number | undefined>,
): Promise<Run> {
  return withDocLock(deps, artifact.id, async (lock) => {
    const { tx } = lock;
    const locked = inTx(deps, tx);
    await lockArtifact(tx, artifact.id, "threads");
    const run = await findRun(locked, artifact.row.orgId, id);
    const deciding = status === "accepted" || status === "rejected";
    if (
      run?.artifactId !== artifact.id ||
      (run.status !== "active" && !(deciding && run.status === "finished"))
    )
      throw notActive();
    if (run.status === "active") await lockRunJobs(tx, artifact.id, [id]);
    await lockRuns(tx, artifact.id);
    const version = await apply?.(lock, locked, run);
    const [done] = await tx
      .update(editRuns)
      .set({ status, finishedAt: run.finishedAt ?? deps.clock.now(), decidedBy, version })
      .where(eq(editRuns.id, id))
      .returning();
    if (!done) throw notActive();
    const after: After = [];
    if (run.status === "active")
      await settleRunJob(deps, tx, id, status === "cancelled" ? "cancelled" : "done", after);
    await log(locked, artifact, done, "run_finished");
    for (const tell of after) lock.after(tell);
    lock.after(() => notifyRun(deps, done));
    return one(locked, done);
  });
}

/** The agent finishes: a direct run checkpoints as `delegate`; a suggestion run waits for a person. */
export async function finishRun(
  deps: Deps,
  caller: Member,
  artifact: LoadedArtifact,
  row: RunRow,
  message?: string,
): Promise<Run> {
  if (!ownsRun(caller, row)) throw new ApiError("forbidden", "Only the run's own agent finishes it.");
  return endRun(deps, artifact, row.id, "finished", undefined, async (lock, _locked, run) => {
    if (run.edits !== "direct") return;
    const made = await checkpointLocked(
      deps,
      lock,
      { row: artifact.row, project: artifact.project },
      {
        kind: "delegate",
        personId: run.startedBy,
        agent: run.agent,
        message: message ? `${run.goal}\n\n${message}` : run.goal,
      },
    );
    return made.version;
  });
}

/** Its owner, or anyone who can accept, stops a run. A direct run keeps what it already applied. */
export async function cancelRun(deps: Deps, caller: Caller, artifact: LoadedArtifact, row: RunRow) {
  if (!ownsRun(caller, row) && !can(caller, "artifact.accept", artifact)) {
    throw new ApiError("forbidden", "Only the run's person, or someone who can accept changes, stops it.");
  }
  return endRun(deps, artifact, row.id, "cancelled", caller.kind === "person" ? caller.person.id : null);
}

const openOf = (deps: Deps, runId: string) =>
  deps.db
    .select()
    .from(suggestions)
    .where(and(eq(suggestions.runId, runId), eq(suggestions.status, "open")))
    .orderBy(asc(suggestions.createdAt), asc(suggestions.id))
    .limit(SUGGESTIONS_OPEN_MAX);

const openBatches = (deps: Deps, runId: string) =>
  deps.db
    .select()
    .from(boardSuggestions)
    .where(and(eq(boardSuggestions.runId, runId), eq(boardSuggestions.status, "open")))
    .orderBy(asc(boardSuggestions.createdAt), asc(boardSuggestions.id))
    .limit(SUGGESTIONS_OPEN_MAX);

/**
 * A person accepts a suggestion run's change set (13, "Runs"; 14, "Suggestions, runs and acceptance"): its
 * open suggestions apply in creation order, then one `delegate` checkpoint by the person who accepted, all
 * in one transaction under the page's lock. Each applies in its own savepoint, so a held or stale one is
 * skipped and stays open. If the checkpoint fails, nothing was accepted and the run can be accepted again.
 */
export async function acceptRun(
  deps: Deps,
  caller: Extract<Caller, { kind: "person" }>,
  artifact: LoadedArtifact,
  row: RunRow,
  force: boolean,
): Promise<Run> {
  if (row.edits !== "suggestion") throw notActive();
  return endRun(deps, artifact, row.id, "accepted", caller.person.id, async (lock, locked) => {
    let count = 0;
    const accepts =
      lock.row?.kind === "board"
        ? (await openBatches(locked, row.id)).map(
            ({ id }) =>
              (point: DocLock) =>
                acceptBoardLocked(deps, caller, artifact, id, force, point),
          )
        : (await openOf(locked, row.id)).map(
            (suggestion) => (point: DocLock) =>
              applySuggestionLocked(deps, caller, artifact, suggestion, force, point),
          );
    for (const accept of accepts) {
      try {
        const { status } = await inSavepoint<{ status: SuggestionStatus }>(lock, accept);
        if (status === "accepted") count += 1;
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== "conflict") throw error;
      }
    }
    const made = await checkpointLocked(
      deps,
      lock,
      { row: artifact.row, project: artifact.project },
      { kind: "delegate", personId: caller.person.id, agent: row.agent, message: row.goal },
    );
    await logDecision(locked, artifact, caller.person.id, "suggestion_accepted", {
      run: row.id,
      count,
      ...(await documentContext(locked, artifact)),
    });
    return made.version;
  });
}

export async function rejectRun(
  deps: Deps,
  caller: Extract<Caller, { kind: "person" }>,
  artifact: LoadedArtifact,
  row: RunRow,
  note?: string,
): Promise<Run> {
  if (row.edits !== "suggestion") throw notActive();
  return endRun(deps, artifact, row.id, "rejected", caller.person.id, async (_lock, locked) => {
    // Neither change set is applied, so one update per table suffices.
    const decision = {
      status: "rejected" as const,
      decidedAt: deps.clock.now(),
      decidedBy: caller.person.id,
      decisionNote: note ?? null,
    };
    const rejected = await locked.db
      .update(suggestions)
      .set(decision)
      .where(and(eq(suggestions.runId, row.id), eq(suggestions.status, "open")))
      .returning({ id: suggestions.id });
    const boards = await locked.db
      .update(boardSuggestions)
      .set(decision)
      .where(and(eq(boardSuggestions.runId, row.id), eq(boardSuggestions.status, "open")))
      .returning({ id: boardSuggestions.id });
    await logDecision(locked, artifact, caller.person.id, "suggestion_rejected", {
      run: row.id,
      count: rejected.length + boards.length,
    });
    return undefined;
  });
}

/** Active runs on a page, for `DocState`. */
export async function activeRuns(deps: Deps, artifactId: string) {
  const rows = await deps.db
    .select()
    .from(editRuns)
    .where(and(eq(editRuns.artifactId, artifactId), eq(editRuns.status, "active")))
    .limit(5);
  return toRuns(deps, rows);
}

/** Finished runs with changes still waiting, newest first, for a person who may take them (`DocState`). */
export async function runsToReview(deps: Deps, caller: Caller, artifact: LoadedArtifact) {
  if (!can(caller, "artifact.accept", artifact)) return [];
  const waiting = deps.db
    .select({ id: suggestions.id })
    .from(suggestions)
    .where(and(eq(suggestions.runId, editRuns.id), eq(suggestions.status, "open")));
  const rows = await deps.db
    .select()
    .from(editRuns)
    .where(and(eq(editRuns.artifactId, artifact.id), eq(editRuns.status, "finished"), exists(waiting)))
    .orderBy(desc(editRuns.finishedAt))
    .limit(5);
  return toRuns(deps, rows);
}

/** Runs an authorized board editor can review; goals remain hidden from readers. */
export async function boardRuns(deps: Deps, caller: Caller, artifact: LoadedArtifact) {
  const rows = await deps.db
    .select()
    .from(editRuns)
    .where(and(eq(editRuns.artifactId, artifact.id), inArray(editRuns.status, ["active", "finished"])))
    .orderBy(desc(editRuns.startedAt))
    .limit(100);
  return toRuns(
    deps,
    rows.filter(
      (row) => row.status === "active" || ownsRun(caller, row) || can(caller, "artifact.accept", artifact),
    ),
  );
}

/** Draft event kinds and frequency are private, just like their content. */
export async function visibleActivity(
  deps: Deps,
  caller: Caller,
  artifact: LoadedArtifact,
  event: { kind: string; payload: Record<string, unknown> },
) {
  if (can(caller, "artifact.edit", artifact)) return true;
  if (
    ["edited", "suggested", "suggestion_accepted", "suggestion_rejected", "suggestion_withdrawn"].includes(
      event.kind,
    )
  )
    return false;
  if (event.kind !== "run_started" && event.kind !== "run_finished") return true;
  const id = event.payload.run;
  if (typeof id !== "string") return false;
  const run = await findRun(deps, artifact.row.orgId, id);
  return Boolean(
    run &&
      run.artifactId === artifact.id &&
      (ownsRun(caller, run) || (event.kind === "run_finished" && run.status === "accepted")),
  );
}
