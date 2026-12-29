import { type AgentJob, JOB_KINDS, StartJob } from "@artifacts/schema";
import { and, eq, gt, inArray } from "drizzle-orm";
import { findArtifact, type LoadedArtifact, toProject } from "../auth/access.ts";
import type { Caller } from "../auth/caller.ts";
import { can } from "../auth/can.ts";
import { inTx } from "../db/index.ts";
import { lockArtifact } from "../db/locks.ts";
import { deliveries, editRuns, versions } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { editability } from "../editing/store.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { isUuid } from "../http/params.ts";
import { artifactParam } from "../http/resources.ts";
import { type ApiContext, type Routes, requireCan } from "../http/routes.ts";
import { dispatchNow } from "./dispatcher.ts";
import { type After, endJob, jobViews, notifyJob, queueJob, requireRunner } from "./jobs.ts";
import { type Delivery, leaseCutoff } from "./service.ts";

const notFound = () => new ApiError("not_found", "Not found.");

function browser(caller: Caller) {
  // Starting an agent on a machine is the person's own act, never a token's (17, "Principles").
  if (caller.kind !== "person") throw new ApiError("forbidden", "Sign in to start work on a machine.");
  return caller;
}

/** A job in this organization, with the artifact it's on, checked like any artifact route. */
function jobParam(deps: Deps) {
  return async function load(c: ApiContext): Promise<LoadedArtifact & { job: Delivery }> {
    const id = c.req.param("id");
    const [job] = isUuid(id)
      ? await deps.db
          .select()
          .from(deliveries)
          .where(
            and(
              eq(deliveries.orgId, c.get("org").id),
              eq(deliveries.id, id),
              inArray(deliveries.kind, [...JOB_KINDS]),
            ),
          )
      : [];
    const artifact = job && (await findArtifact(deps, job.orgId, job.artifactId));
    if (!job || !artifact) throw notFound();
    return { ...artifact, job };
  };
}

export function jobRoutes(routes: Routes, deps: Deps) {
  const { db, clock } = deps;

  async function view(caller: Caller, id: string): Promise<AgentJob> {
    const [job] = await jobViews(
      deps,
      caller,
      await db.select().from(deliveries).where(eq(deliveries.id, id)),
    );
    if (!job) throw notFound();
    return job;
  }

  routes.post(
    "/api/artifacts/:id/jobs",
    { action: "artifact.edit", resource: artifactParam(deps), writes: true },
    async (c) => {
      const caller = browser(c.var.caller);
      const { resource } = c.var;
      const body = await parseBody(c, StartJob);
      const { id: personId } = caller.person;
      const row = await db.transaction(async (tx) => {
        await lockArtifact(tx, resource.id, "threads");
        const locked = inTx(deps, tx);
        const artifact = await findArtifact(locked, resource.row.orgId, resource.id);
        if (!artifact) throw notFound();
        // Again under the lock: someone may have archived it, or changed who can edit.
        requireCan(caller, "artifact.edit", artifact);
        const now = clock.now();
        if (body.kind === "source") {
          requireCan(caller, "project.publish", await toProject(locked, artifact.project));
          const [version] = await tx
            .select({ wiki: versions.wiki })
            .from(versions)
            .where(and(eq(versions.artifactId, artifact.id), eq(versions.n, artifact.row.latestVersion)));
          if (version?.wiki?.role !== "source")
            throw new ApiError("conflict", "This page isn't a source.", { reason: "not_source" });
          return queueJob(tx, { kind: "source", artifact, personId, now });
        }
        const state = await editability(locked, artifact);
        if (!state.editable)
          throw new ApiError("conflict", "This page can't be edited here.", {
            reason: "not_editable",
            editable: state.reason,
          });
        const [run] = await tx
          .select({ id: editRuns.id })
          .from(editRuns)
          .where(
            and(
              eq(editRuns.artifactId, artifact.id),
              eq(editRuns.status, "active"),
              gt(editRuns.expiresAt, now),
            ),
          )
          .limit(1);
        if (run)
          throw new ApiError("conflict", "An agent is already working on this page.", {
            reason: "run_active",
          });
        const queued = await queueJob(tx, { kind: "delegate", artifact, personId, goal: body.goal, now });
        // After the queue, so a page with a job says that first. Refusing takes the job back out.
        await requireRunner(tx, personId, artifact, now);
        return queued;
      });
      await dispatchNow(deps, row.orgId);
      const job = await view(caller, row.id);
      notifyJob(deps, row, job.state);
      return c.json(job, 201);
    },
  );

  routes.post("/api/jobs/:id/cancel", { action: "artifact.read", resource: jobParam(deps) }, async (c) => {
    const caller = browser(c.var.caller);
    const { resource } = c.var;
    if (resource.job.requestedBy !== caller.person.id && !can(caller, "artifact.accept", resource))
      throw new ApiError(
        "forbidden",
        "Only the person who asked, or someone who can accept changes, stops it.",
      );
    const after: After = [];
    await db.transaction(async (tx) => {
      // `content` first, so no edit already on its way lands after the person was told it stopped.
      await lockArtifact(tx, resource.id, "content");
      await lockArtifact(tx, resource.id, "threads");
      const [row] = await tx
        .select()
        .from(deliveries)
        .where(eq(deliveries.id, resource.job.id))
        .for("update");
      if (!row) throw notFound();
      if (row.status === "cancelled") return;
      if (row.finishedAt || row.status === "failed")
        throw new ApiError("conflict", "That job is already over.", { reason: "job_over" });
      const taken = row.status === "sent" || (row.claimedAt && row.claimedAt > leaseCutoff(clock.now()));
      if (row.kind === "source" && taken)
        throw new ApiError("conflict", "T3 already has it. Stop it there.", { reason: "job_sent" });
      await endJob(deps, tx, row, { state: "cancelled" }, after, caller.person.id);
    });
    for (const tell of after) tell();
    return c.json({ ok: true });
  });
}
