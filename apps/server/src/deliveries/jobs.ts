import type { AgentJob, JobKind, JobState, T3Ref } from "@artifacts/schema";
import {
  DAY_MS,
  JOB_KINDS,
  JOB_MAX_MS,
  MINUTE_MS,
  SOURCE_JOBS_MAX,
  SOURCE_SESSION_MAX,
  SOURCE_SESSION_MS,
} from "@artifacts/schema";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import {
  findArtifact,
  findArtifacts,
  type LoadedArtifact,
  type LoadedProject,
  toProject,
} from "../auth/access.ts";
import type { Caller } from "../auth/caller.ts";
import { can } from "../auth/can.ts";
import { inTx, type Tx } from "../db/index.ts";
import { lockArtifact } from "../db/locks.ts";
import { activity, artifacts, connectors, deliveries, editRuns, people, tokens } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { documentContext, startRun } from "../editing/runs.ts";
import { editability } from "../editing/store.ts";
import { ApiError } from "../http/errors.ts";
import { type Delivery, jobMachineOrder, leaseCutoff, type Machine, online, threadLink } from "./service.ts";

/**
 * Agent jobs (17): a Delegate run, or a source to file, done by a T3 session on the asker's own machine.
 * A job is a delivery, so it's placed, claimed and retried like one.
 */

/** Not over yet: still in the queue, or its session hasn't ended. */
export const openJob = or(
  inArray(deliveries.status, ["pending", "waiting", "routing"]),
  and(eq(deliveries.status, "sent"), isNull(deliveries.finishedAt)),
);

type Db = Deps["db"] | Tx;
/** What waits for the commit: an editor told sooner would read the old state. */
export type After = (() => void)[];
export const isJob = (row: Pick<Delivery, "kind">): row is Delivery & { kind: JobKind } =>
  (JOB_KINDS as readonly string[]).includes(row.kind);

/** One person's sources, one at a time. It comes after an artifact's `content`, `threads` and run locks. */
const lockSources = (tx: Tx, personId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${personId}, 17))`);

/**
 * Puts a job in the queue. `personId` is whoever asked, in a signed-in browser: the only person whose
 * machines it can go to. Call it holding the artifact's `threads` lock, so two presses make one job.
 */
export async function queueJob(
  tx: Tx,
  input: { id?: string; artifact: LoadedArtifact; personId: string; now: Date } & (
    | { kind: "delegate"; goal: string }
    | { kind: "source"; sourceTitle?: string | null }
  ),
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
  let job: Delivery["job"];
  if (input.kind === "source") {
    // One person's sources are counted one at a time, or two at once could both be the last allowed.
    await lockSources(tx, personId);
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
    let sourceTitle = input.sourceTitle;
    if (sourceTitle === undefined) {
      // A new filing job uses the title captured on creation, even after the page is renamed.
      const [previous] = await tx
        .select({ job: deliveries.job })
        .from(deliveries)
        .where(
          and(
            eq(deliveries.orgId, orgId),
            eq(deliveries.artifactId, artifact.id),
            eq(deliveries.kind, "source"),
          ),
        )
        .orderBy(desc(deliveries.createdAt))
        .limit(1);
      sourceTitle = previous?.job?.sourceTitle ?? null;
    }
    job = { sourceTitle };
  } else {
    job = { goal: input.goal };
  }
  const [row] = await tx
    .insert(deliveries)
    .values({
      id: input.id ?? Bun.randomUUIDv7(),
      orgId,
      artifactId: artifact.id,
      kind,
      status: "pending",
      job,
      requestedBy: personId,
      readyAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return row as Delivery;
}

type Runner = {
  machine: Machine;
  person: typeof people.$inferSelect;
  token: typeof tokens.$inferSelect;
};

/** People's own connected machines, each with a sign-in that still works, in the order jobs try them. */
export async function runnersOf(db: Db, orgId: string, personIds: string[], now: Date): Promise<Runner[]> {
  if (!personIds.length) return [];
  return db
    .select({ machine: connectors, person: people, token: tokens })
    .from(connectors)
    .innerJoin(people, eq(people.id, connectors.personId))
    .innerJoin(tokens, eq(tokens.id, connectors.tokenId))
    .where(
      and(
        eq(connectors.orgId, orgId),
        inArray(connectors.personId, personIds),
        isNull(connectors.revokedAt),
        isNull(people.removedAt),
        eq(tokens.orgId, orgId),
        eq(tokens.personId, connectors.personId),
        eq(tokens.kind, "cli"),
        isNull(tokens.revokedAt),
        or(isNull(tokens.expiresAt), gt(tokens.expiresAt, now)),
      ),
    )
    .orderBy(...jobMachineOrder);
}

const allowed = (caller: Caller, kind: JobKind, artifact: LoadedArtifact, project: LoadedProject) =>
  can(caller, "artifact.edit", artifact) && (kind === "delegate" || can(caller, "project.publish", project));

/** Whether a machine's own sign-in can do the work, scopes included. */
const mayRun = ({ person, token }: Runner, kind: JobKind, artifact: LoadedArtifact, project: LoadedProject) =>
  allowed({ kind: "cliToken", person, tokenId: token.id, scopes: token.scopes }, kind, artifact, project);

/** Whoever asked, as they stand now and without any share link, or null once they can't ask for this. */
async function askerOf(
  db: Db,
  row: Delivery & { kind: JobKind },
  artifact: LoadedArtifact,
  project: LoadedProject,
) {
  if (!row.requestedBy) return null;
  const [person] = await db
    .select()
    .from(people)
    .where(and(eq(people.id, row.requestedBy), eq(people.orgId, row.orgId), isNull(people.removedAt)));
  if (!person) return null;
  const caller = { kind: "person" as const, person, sessionId: "", recentAuth: false };
  return allowed(caller, row.kind, artifact, project) ? caller : null;
}

/** The first of the asker's machines that can do a job, or why none can (17, "Placement"). */
export async function placeJob(
  db: Db,
  kind: JobKind,
  personId: string,
  artifact: LoadedArtifact,
  now: Date,
): Promise<Machine | null> {
  const project = await toProject({ db: db as Deps["db"] }, artifact.project);
  const runners = await runnersOf(db, artifact.row.orgId, [personId], now);
  return (
    runners.find(
      (runner) =>
        runner.machine.runsJobs && online(runner.machine, now) && mayRun(runner, kind, artifact, project),
    )?.machine ?? null
  );
}

/** Refuses a Delegate none of the person's machines could ever take, with what they can do about it. */
export async function requireRunner(db: Db, personId: string, artifact: LoadedArtifact, now: Date) {
  const refuse = (reason: string, text: string) => new ApiError("conflict", text, { reason });
  const runners = await runnersOf(db, artifact.row.orgId, [personId], now);
  const [first] = runners;
  if (!first) throw refuse("no_machine", "Connect T3 on one of your machines first.");
  const current = runners.filter(({ machine }) => machine.runsJobs);
  const [able] = current;
  if (!able)
    throw refuse(
      "old_connector",
      `Update Artifacts on ${first.machine.label} first: run artifacts upgrade there and restart the connector.`,
    );
  const project = await toProject({ db: db as Deps["db"] }, artifact.project);
  if (current.some((runner) => mayRun(runner, "delegate", artifact, project))) return;
  throw refuse(
    "edit_scope",
    able.token.scopes.includes("edit")
      ? `The agent on ${able.machine.label} needs edit access to this page.`
      : `Sign in again on ${able.machine.label} with artifacts login, so agents there can edit pages.`,
  );
}

/** Tells the page's open editors to read the job again. Call it after the commit. */
export function notifyJob(
  deps: Deps,
  row: Pick<Delivery, "id" | "kind" | "artifactId">,
  state: JobState | "cancelled",
) {
  if (row.kind === "delegate") deps.docs?.notify(row.artifactId, "c", { t: "job", id: row.id, state });
}

export type JobEnd =
  | { state: "done" | "stopped" | "cancelled" }
  | { state: "failed"; result: NonNullable<Delivery["result"]> };

/**
 * A job is over, and its run with it, so a page is never held by work nobody does (17, "How it ends").
 * The caller holds the artifact's `threads` lock and sends `after` once it has committed.
 */
export async function endJob(
  deps: Deps,
  tx: Tx,
  row: Delivery,
  end: JobEnd,
  after: After,
  decidedBy: string | null = null,
) {
  const now = deps.clock.now();
  const started = !!row.sentAt || !!row.job?.run;
  await tx
    .update(deliveries)
    .set({
      status: end.state === "failed" || end.state === "cancelled" ? end.state : "sent",
      outcome: end.state === "done" ? "done" : end.state !== "failed" && started ? "stopped" : null,
      finishedAt: now,
      updatedAt: now,
      // A run can end before its session's receipt arrives: the claim stays, so that receipt still counts.
      ...(end.state === "failed" ? { claimedAt: null, result: end.result } : {}),
    })
    .where(eq(deliveries.id, row.id));
  after.push(() => notifyJob(deps, row, end.state));
  if (!row.job?.run) return;
  const [run] = await tx
    .update(editRuns)
    .set({ status: "cancelled", finishedAt: now, decidedBy })
    .where(and(eq(editRuns.id, row.job.run), eq(editRuns.status, "active")))
    .returning();
  if (!run) return;
  const [artifact] = await tx.select().from(artifacts).where(eq(artifacts.id, run.artifactId));
  if (artifact)
    await tx.insert(activity).values({
      id: Bun.randomUUIDv7(),
      orgId: run.orgId,
      artifactId: run.artifactId,
      projectId: artifact.projectId,
      actorPersonId: decidedBy ?? run.startedBy,
      agent: run.agent,
      kind: "run_finished",
      payload: {
        run: run.id,
        goal: run.goal,
        status: run.status,
        version: run.version,
        ...(await documentContext(inTx(deps, tx), { id: artifact.id, row: artifact })),
      },
      createdAt: now,
    });
  after.push(() => deps.docs?.notify(run.artifactId, "c", { t: "run", id: run.id, status: run.status }));
}

/**
 * A run ended, so its job did too: finished is `done`, expired is `stopped`, and a person's cancel or
 * decision to take the page back is `cancelled`. Take the artifact's `threads` lock before writing the
 * run's row, and call this in the same transaction.
 */
export async function settleRunJob(
  deps: Deps,
  tx: Tx,
  runId: string,
  state: "done" | "stopped" | "cancelled",
  after: After,
) {
  const [row] = await tx
    .select()
    .from(deliveries)
    .where(and(eq(deliveries.kind, "delegate"), sql`${deliveries.job}->>'run' = ${runId}`, openJob))
    .for("update");
  if (row) await endJob(deps, tx, row, { state }, after);
}

/** The page is archived, deleted or can't be edited any more: its open jobs and their runs end with it. */
export async function cancelJobsOn(deps: Deps, tx: Tx, artifactId: string, after: After) {
  const rows = await tx
    .select()
    .from(deliveries)
    .where(and(eq(deliveries.artifactId, artifactId), inArray(deliveries.kind, [...JOB_KINDS]), openJob))
    .for("update");
  for (const row of rows) await endJob(deps, tx, row, { state: "cancelled" }, after);
}

/** Whether a job may still go ahead: its page is there, and the person who asked can still ask. */
export async function jobStands(tx: Tx, row: Delivery & { kind: JobKind }, artifact: LoadedArtifact | null) {
  if (!artifact || artifact.archivedAt || artifact.deletedAt) return false;
  const project = await toProject({ db: tx as unknown as Deps["db"] }, artifact.project);
  return !!(await askerOf(tx, row, artifact, project));
}

/**
 * The session the person's last source in this wiki went to, if this one can follow it there (17, "One
 * session per wiki at a time"). `"busy"`: a source is on its way to a session nobody has reported yet.
 */
async function sessionFor(
  tx: Tx,
  row: Delivery,
  artifact: LoadedArtifact,
  machine: Machine,
  now: Date,
): Promise<T3Ref | "busy" | null> {
  const personId = row.requestedBy as string;
  await lockSources(tx, personId);
  const wiki = and(
    eq(deliveries.orgId, row.orgId),
    eq(deliveries.kind, "source"),
    eq(deliveries.requestedBy, personId),
    eq(artifacts.projectId, artifact.projectId),
    ne(deliveries.id, row.id),
  );
  const [claimed] = await tx
    .select({ id: deliveries.id })
    .from(deliveries)
    .innerJoin(artifacts, eq(artifacts.id, deliveries.artifactId))
    .where(and(wiki, eq(deliveries.status, "routing"), gt(deliveries.claimedAt, leaseCutoff(now))))
    .limit(1);
  if (claimed) return "busy";
  const [last] = await tx
    .select({ target: deliveries.target, connectorId: deliveries.connectorId, sentAt: deliveries.sentAt })
    .from(deliveries)
    .innerJoin(artifacts, eq(artifacts.id, deliveries.artifactId))
    .where(and(wiki, isNotNull(deliveries.sentAt)))
    .orderBy(desc(deliveries.sentAt), desc(deliveries.id))
    .limit(1);
  const target = last?.target;
  if (
    !target ||
    !last.sentAt ||
    last.connectorId !== machine.id ||
    target.environmentId !== machine.environmentId ||
    now.getTime() - last.sentAt.getTime() >= SOURCE_SESSION_MS ||
    ENDED.has(machine.threads.find((thread) => thread.threadId === target.threadId)?.status ?? "")
  )
    return null;
  const [had] = await tx
    .select({
      n: sql<number>`count(*)::int`,
      stopped: sql<boolean>`coalesce(bool_or(${deliveries.outcome} = 'stopped'), false)`,
    })
    .from(deliveries)
    .where(
      and(
        eq(deliveries.connectorId, machine.id),
        eq(deliveries.kind, "source"),
        isNotNull(deliveries.sentAt),
        sql`${deliveries.target}->>'threadId' = ${target.threadId}`,
      ),
    );
  return had && had.n < SOURCE_SESSION_MAX && !had.stopped ? target : null;
}

/**
 * Everything a job needs before its machine takes it, checked again under the artifact's `threads` lock:
 * the page, the person, the machine and its sign-in, then the run or the session. Null when it can't go
 * now, with the row left as it should be.
 */
export async function prepareClaim(
  deps: Deps,
  tx: Tx,
  row: Delivery & { kind: JobKind },
  artifact: LoadedArtifact | null,
  machine: Machine,
  after: After,
): Promise<Partial<Delivery> | null> {
  const now = deps.clock.now();
  const put = (set: Partial<Delivery>) =>
    tx
      .update(deliveries)
      .set({ claimedAt: null, updatedAt: now, ...set })
      .where(eq(deliveries.id, row.id));
  const locked = inTx(deps, tx);
  const project = artifact && (await toProject(locked, artifact.project));
  const asker =
    artifact && project && !artifact.archivedAt && !artifact.deletedAt
      ? await askerOf(tx, row, artifact, project)
      : null;
  if (!artifact || !project || !asker) {
    await endJob(deps, tx, row, { state: "cancelled" }, after);
    return null;
  }
  const runner = (await runnersOf(tx, row.orgId, [asker.person.id], now)).find(
    (entry) => entry.machine.id === machine.id && entry.token.id === machine.tokenId,
  );
  if (!runner || !mayRun(runner, row.kind, artifact, project)) {
    await put({ status: "pending", connectorId: null });
    return null;
  }
  if (row.kind === "source") {
    const target = await sessionFor(tx, row, artifact, runner.machine, now);
    return target === "busy" ? null : { target };
  }
  if (row.job?.run) {
    const [run] = await tx.select().from(editRuns).where(eq(editRuns.id, row.job.run));
    if (run?.status === "active" && run.expiresAt > now) return {};
    await endJob(deps, tx, row, { state: endOf(run?.status) }, after);
    return null;
  }
  if (!(await editability(locked, artifact)).editable) {
    const error = "This page can't be edited here any more.";
    await endJob(
      deps,
      tx,
      row,
      { state: "failed", result: { outcome: "failed", error, retry: false } },
      after,
    );
    return null;
  }
  const goal = row.job?.goal ?? "";
  try {
    // Nobody hears of the run until the claim it belongs to has committed.
    const run = await startRun({ ...locked, docs: undefined }, asker, artifact, { goal }, tx);
    after.push(() => deps.docs?.notify(artifact.id, "c", { t: "run", id: run.id, status: run.status }));
    return { job: { goal, run: run.id } };
  } catch (error) {
    if (!(error instanceof ApiError) || error.details?.reason !== "run_active") throw error;
    // Another agent has the page: wait a minute, which isn't a failed attempt.
    await put({ status: "pending", connectorId: null, readyAt: new Date(now.getTime() + MINUTE_MS) });
    return null;
  }
}

/** How a job whose run is over ended. */
const endOf = (status: string | undefined) =>
  status === "finished" || status === "accepted" || status === "rejected"
    ? "done"
    : status === "cancelled"
      ? "cancelled"
      : "stopped";

/** T3's words for a session that stopped before it was done. */
const ENDED = new Set(["failed", "interrupted"]);
/** A heartbeat can be older than the message it doesn't know about yet. */
const SETTLE_MS = 2 * MINUTE_MS;
const WORD_MS = 10 * MINUTE_MS;

/** A machine's heartbeat says how its sessions are: ends the jobs whose session has (17, "A job's state"). */
export async function settleJobs(deps: Deps, machine: Machine) {
  const now = deps.clock.now();
  const sent = and(
    eq(deliveries.orgId, machine.orgId),
    eq(deliveries.connectorId, machine.id),
    inArray(deliveries.kind, [...JOB_KINDS]),
    eq(deliveries.status, "sent"),
    isNull(deliveries.finishedAt),
    lte(deliveries.sentAt, new Date(now.getTime() - SETTLE_MS)),
  );
  const status = new Map(machine.threads.map((thread) => [thread.threadId, thread.status]));
  for (const entry of await deps.db.select().from(deliveries).where(sent)) {
    const word = status.get(entry.target?.threadId ?? "");
    if (word === "running" && now.getTime() - entry.updatedAt.getTime() >= WORD_MS)
      await deps.db
        .update(deliveries)
        .set({ updatedAt: now })
        .where(and(eq(deliveries.id, entry.id), sent));
    if (word !== "completed" && !ENDED.has(word ?? "")) continue;
    const after: After = [];
    await deps.db.transaction(async (tx) => {
      await lockArtifact(tx, entry.artifactId, "threads");
      const [row] = await tx
        .select()
        .from(deliveries)
        .where(and(eq(deliveries.id, entry.id), sent))
        .for("update");
      if (!row) return;
      let state: "done" | "stopped" = word === "completed" ? "done" : "stopped";
      if (row.job?.run) {
        const [run] = await tx
          .select({ status: editRuns.status })
          .from(editRuns)
          .where(eq(editRuns.id, row.job.run));
        state = endOf(run?.status) === "done" ? "done" : "stopped";
      }
      await endJob(deps, tx, row, { state }, after);
    });
    for (const tell of after) tell();
  }
}

/** Sent jobs that heard nothing for `JOB_MAX_MS` stop, and ones that lost their page or person are cancelled. */
export async function sweepSentJobs(deps: Deps, tx: Tx, after: After, orgId?: string) {
  const sent = and(
    orgId ? eq(deliveries.orgId, orgId) : undefined,
    inArray(deliveries.kind, [...JOB_KINDS]),
    eq(deliveries.status, "sent"),
    isNull(deliveries.finishedAt),
  );
  const rows = await tx.select().from(deliveries).where(sent).orderBy(asc(deliveries.updatedAt)).limit(200);
  const quiet = deps.clock.now().getTime() - JOB_MAX_MS;
  for (const entry of rows) {
    const [lock] = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtextextended(${entry.artifactId}, 1)) as locked`,
    );
    if (!lock?.locked) continue;
    const [row] = await tx
      .select()
      .from(deliveries)
      .where(and(eq(deliveries.id, entry.id), sent))
      .for("update");
    if (!row || !isJob(row)) continue;
    if (!(await jobStands(tx, row, await findArtifact({ db: tx }, row.orgId, row.artifactId))))
      await endJob(deps, tx, row, { state: "cancelled" }, after);
    else if (row.updatedAt.getTime() <= quiet) await endJob(deps, tx, row, { state: "stopped" }, after);
  }
}

/** Jobs as people see them (17, "A job's state"). A machine, a link and an error are only the asker's. */
export async function jobViews(deps: Deps, caller: Caller, rows: Delivery[]): Promise<AgentJob[]> {
  const jobs = rows.filter(isJob);
  const [row] = jobs;
  if (!row) return [];
  const { db } = deps;
  const now = deps.clock.now();
  const viewer = caller.kind === "person" || caller.kind === "cliToken" ? caller.person.id : null;
  const askers = [...new Set(jobs.flatMap((job) => job.requestedBy ?? []))];
  const taken = (job: Delivery) => !!job.claimedAt && job.claimedAt > leaseCutoff(now);
  const open = (job: Delivery) => ["pending", "waiting", "routing"].includes(job.status);
  // Only a job nobody has taken depends on which machines are online.
  const untaken = jobs.filter((job) => open(job) && !taken(job));
  const [names, labels, runners, resources] = await Promise.all([
    db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, askers)),
    db
      .select({ id: connectors.id, label: connectors.label })
      .from(connectors)
      .where(inArray(connectors.id, [...new Set(jobs.flatMap((job) => job.connectorId ?? []))])),
    untaken.length ? runnersOf(db, row.orgId, askers, now) : [],
    findArtifacts(
      deps,
      row.orgId,
      untaken.map((job) => job.artifactId),
    ),
  ]);
  const projects = new Map<string, LoadedProject>();
  const views: AgentJob[] = [];
  for (const job of jobs) {
    const mine = !!viewer && job.requestedBy === viewer;
    let state: JobState;
    let machine = labels.find((entry) => entry.id === job.connectorId)?.label ?? null;
    if (job.status === "failed") state = "failed";
    else if (job.finishedAt) state = job.outcome ?? "stopped";
    else if (job.status === "sent") state = "working";
    else if (taken(job)) state = "starting";
    else {
      const artifact = resources.get(job.artifactId);
      const project =
        artifact && (projects.get(artifact.projectId) ?? (await toProject(deps, artifact.project)));
      if (project) projects.set(project.id, project);
      const able = runners.filter(
        (runner) =>
          runner.person.id === job.requestedBy &&
          runner.machine.runsJobs &&
          artifact &&
          project &&
          mayRun(runner, job.kind, artifact, project),
      );
      const ready = able.find((runner) => online(runner.machine, now));
      state = ready ? "starting" : "waiting";
      machine = (ready ?? able[0])?.machine.label ?? null;
    }
    views.push({
      id: job.id,
      kind: job.kind,
      state,
      machine: mine ? machine : null,
      link: mine && job.sentAt && job.target ? threadLink(job.target) : null,
      goal: job.job?.goal ?? null,
      run: job.job?.run ?? null,
      by: names.find((person) => person.id === job.requestedBy)?.name ?? "Someone",
      mine,
      at: job.createdAt.toISOString(),
      error: mine && job.status === "failed" && job.result?.outcome === "failed" ? job.result.error : null,
    });
  }
  return views;
}

/**
 * The job to show on each artifact (17, "A job's state"). An artifact with none isn't in the map. A
 * Delegate's goal is for editors, so ask for those only for someone who can edit.
 */
export async function jobsOn(
  deps: Deps,
  caller: Caller,
  kind: JobKind,
  artifactIds: string[],
): Promise<Map<string, AgentJob>> {
  if (!artifactIds.length) return new Map();
  let rows = await deps.db
    .selectDistinctOn([deliveries.artifactId])
    .from(deliveries)
    .where(
      and(
        inArray(deliveries.artifactId, artifactIds),
        eq(deliveries.kind, kind),
        ne(deliveries.status, "cancelled"),
      ),
    )
    .orderBy(deliveries.artifactId, desc(deliveries.createdAt), desc(deliveries.id));
  if (kind === "delegate" && rows.length) {
    const recent = deps.clock.now().getTime() - DAY_MS;
    const runs = await deps.db
      .select({ artifactId: editRuns.artifactId, startedAt: sql<string>`max(${editRuns.startedAt})` })
      .from(editRuns)
      .where(
        inArray(
          editRuns.artifactId,
          rows.map((row) => row.artifactId),
        ),
      )
      .groupBy(editRuns.artifactId);
    rows = rows.filter((row) => {
      if (row.status !== "failed" && !row.finishedAt) return true;
      const ended = (row.finishedAt ?? row.updatedAt).getTime();
      const later = runs.find((run) => run.artifactId === row.artifactId);
      return (
        row.outcome !== "done" && ended > recent && !(later && new Date(later.startedAt).getTime() > ended)
      );
    });
  }
  const views = new Map((await jobViews(deps, caller, rows)).map((job) => [job.id, job]));
  return new Map(
    rows.flatMap((row) => {
      const job = views.get(row.id);
      return job ? [[row.artifactId, job] as const] : [];
    }),
  );
}
