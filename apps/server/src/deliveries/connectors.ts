import { ConnectorRegister, DeliveryResult } from "@artifacts/schema";
import { and, eq, isNull, ne } from "drizzle-orm";
import { findArtifact } from "../auth/access.ts";
import { can } from "../auth/can.ts";
import { lockArtifact } from "../db/locks.ts";
import { connectors, deliveries } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { requestOrigin } from "../http/origins.ts";
import { isUuid } from "../http/params.ts";
import type { Routes } from "../http/routes.ts";
import { claimJobs, dispatch, MAX_ATTEMPTS, recordSentHome, retryDelivery } from "./dispatcher.ts";
import { type After, endJob, isJob, notifyJob, settleJobs } from "./jobs.ts";
import {
  connectorView,
  type Delivery,
  firstMachine,
  leaseCutoff,
  ownMachines,
  type Person,
} from "./service.ts";

export const notFound = () => new ApiError("not_found", "Not found.");
const account = { action: "account.read" } as const;

export function connectorRoutes(routes: Routes, deps: Deps) {
  const { db, clock } = deps;
  const owned = (orgId: string, caller: Person, id: string) =>
    and(
      eq(connectors.orgId, orgId),
      eq(connectors.personId, caller.person.id),
      eq(connectors.id, id),
      isNull(connectors.revokedAt),
    );
  async function machineFor(orgId: string, caller: Person, id: string | undefined) {
    if (caller.kind !== "cliToken" || !caller.scopes.includes("read"))
      throw new ApiError("forbidden", "Sign in with a connector token.");
    if (!isUuid(id)) throw notFound();
    const [machine] = await db
      .select()
      .from(connectors)
      .where(and(owned(orgId, caller, id), eq(connectors.tokenId, caller.tokenId)));
    if (!machine) throw notFound();
    return machine;
  }

  routes.post("/api/connectors", account, async (c) => {
    const { org, caller } = c.var;
    if (caller.kind !== "cliToken" || !caller.scopes.includes("read"))
      throw new ApiError("forbidden", "Sign in with a connector token.");
    const body = await parseBody(c, ConnectorRegister);
    const now = clock.now();
    const serverOrigin = await requestOrigin(c, deps);
    const heartbeat = { ...body, serverOrigin, tokenId: caller.tokenId, lastSeenAt: now };
    const [machine] = await db
      .insert(connectors)
      .values({
        id: Bun.randomUUIDv7(),
        ...heartbeat,
        orgId: org.id,
        personId: caller.person.id,
      })
      .onConflictDoUpdate({
        target: [connectors.orgId, connectors.personId, connectors.environmentId],
        set: heartbeat,
        setWhere: isNull(connectors.revokedAt),
      })
      .returning();
    if (!machine) throw new ApiError("conflict", "This machine is already registered or has been revoked.");
    // A job's session may have ended since the last heartbeat (17). The heartbeat itself has been kept.
    await settleJobs(deps, machine).catch((error) =>
      deps.log.error("settling jobs failed", { error: String(error) }),
    );
    return c.json(
      connectorView(machine, now, firstMachine(await ownMachines(db, org.id, caller.person.id, "jobs"))),
    );
  });

  routes.get("/api/connectors", account, async (c) => {
    const { org, caller } = c.var;
    const machines = await ownMachines(db, org.id, caller.person.id, "jobs");
    const first = firstMachine(machines);
    return c.json(machines.map((machine) => connectorView(machine, clock.now(), first)));
  });

  // Where this person's jobs go first (17). Their own choice, in a browser.
  routes.put("/api/connectors/:id/first", account, async (c) => {
    const { org, caller } = c.var;
    if (caller.kind !== "person") throw new ApiError("forbidden", "Sign in to choose a machine.");
    const id = c.req.param("id");
    if (!isUuid(id)) throw notFound();
    const now = clock.now();
    const [machine] = await db
      .update(connectors)
      .set({ firstAt: now })
      .where(owned(org.id, caller, id))
      .returning();
    if (!machine) throw notFound();
    return c.json(connectorView(machine, now, machine.id));
  });

  routes.delete("/api/connectors/:id", account, async (c) => {
    const { org, caller } = c.var;
    const id = c.req.param("id");
    if (!isUuid(id)) throw notFound();
    const [revoked] = await db
      .update(connectors)
      .set({ revokedAt: clock.now() })
      .where(owned(org.id, caller, id))
      .returning({ id: connectors.id });
    if (!revoked) throw notFound();
    return c.body(null, 204);
  });

  routes.get("/api/connectors/:id/deliveries", account, async (c) => {
    const { org, caller } = c.var;
    const id = c.req.param("id");
    const seconds = Number(c.req.query("wait") ?? 0);
    const deadline =
      performance.now() + (Number.isFinite(seconds) ? Math.min(25, Math.max(0, seconds)) * 1000 : 0);
    const signal = c.req.raw.signal;
    let machine = await machineFor(org.id, caller, id);
    const jobs = c.req.query("jobs") === "1";
    if (machine.runsJobs !== jobs)
      await db
        .update(connectors)
        .set({ runsJobs: jobs })
        .where(and(eq(connectors.id, machine.id), ne(connectors.runsJobs, jobs)));
    await dispatch(deps, org.id);
    while (!signal.aborted) {
      const claimed = await claimJobs(deps, machine, caller, jobs);
      if (claimed.length || performance.now() >= deadline) return c.json(claimed);
      await Bun.sleep(Math.min(1000, Math.max(0, deadline - performance.now())));
      machine = await machineFor(org.id, caller, id);
    }
    return c.json([]);
  });

  routes.post("/api/connectors/:id/deliveries/:delivery", account, async (c) => {
    const { org, caller } = c.var;
    const machine = await machineFor(org.id, caller, c.req.param("id"));
    const id = c.req.param("delivery");
    if (!isUuid(id)) throw notFound();
    const result = await parseBody(c, DeliveryResult);
    const now = clock.now();
    const match = and(
      eq(deliveries.id, id),
      eq(deliveries.orgId, org.id),
      eq(deliveries.connectorId, machine.id),
    );
    const after: After = [];
    await db.transaction(async (tx) => {
      const [entry] = await tx.select().from(deliveries).where(match);
      if (!entry) throw notFound();
      await lockArtifact(tx, entry.artifactId, "threads");
      const [row] = await tx.select().from(deliveries).where(match).for("update");
      const resource = row && (await findArtifact({ db: tx }, org.id, row.artifactId));
      if (!row || !resource || !can(caller, "artifact.read", resource)) throw notFound();
      if (result.outcome === "sent" && result.target.environmentId !== machine.environmentId)
        throw new ApiError("invalid", "The thread has to be on this machine.");
      if (isJob(row)) {
        if (result.outcome === "ask") throw new ApiError("invalid", "A job has nothing to ask.");
        // Its run can end while the session is starting. The receipt still says where that session is.
        if (row.finishedAt && row.claimedAt && result.claim === row.claimedAt.toISOString()) {
          if (result.outcome === "sent") checkJobReceipt(row, result);
          await tx
            .update(deliveries)
            .set({
              claimedAt: null,
              ...(result.outcome === "sent" ? { result, target: result.target, sentAt: now } : {}),
            })
            .where(match);
          return;
        }
      }
      if (row.status !== "routing" || !row.claimedAt || row.claimedAt <= leaseCutoff(now))
        throw new ApiError("conflict", "This delivery has no current claim.");
      if (result.claim !== undefined && result.claim !== row.claimedAt.toISOString())
        throw new ApiError("conflict", "This receipt does not match the current claim.");
      if (result.outcome === "sent") {
        const direct = row.kind === "comments" && row.target;
        const expected = row.kind === "start" ? "start" : direct ? "home" : "router";
        // After the claim, so a receipt sent twice is told that, not that its thread is wrong.
        if (isJob(row)) checkJobReceipt(row, result);
        else if (result.routedBy !== expected && !(direct && result.routedBy === "person"))
          throw new ApiError("invalid", "The result does not match how this delivery was routed.");
        if (direct && direct.threadId !== result.target.threadId)
          throw new ApiError("invalid", "The result names a different thread.");
        await tx
          .update(deliveries)
          .set({
            result,
            target: result.target,
            status: "sent",
            sentAt: now,
            claimedAt: null,
            updatedAt: now,
          })
          .where(match);
        if (isJob(row)) after.push(() => notifyJob(deps, row, "working"));
        else await recordSentHome(tx, { ...row, result }, machine.personId, now);
      } else {
        const retry = result.outcome === "failed" && result.retry && row.attempts < MAX_ATTEMPTS;
        if (isJob(row) && !retry && result.outcome === "failed") {
          await endJob(deps, tx, row, { state: "failed", result }, after);
          return;
        }
        const status = result.outcome === "ask" ? "asking" : retry ? "pending" : "failed";
        const schedule = retry ? await retryDelivery(tx, row, now) : {};
        await tx
          .update(deliveries)
          .set({ status, result, claimedAt: null, updatedAt: now, ...schedule })
          .where(match);
        after.push(() => notifyJob(deps, row, "starting"));
      }
    });
    for (const tell of after) tell();
    return c.json({ ok: true });
  });
}

/**
 * A job goes to a session of its own. A source sent to the last one names exactly that session, or the new
 * one that replaced it when it was gone (17, "Receipts").
 */
function checkJobReceipt(row: Delivery, result: Extract<DeliveryResult, { outcome: "sent" }>) {
  const joined = row.target?.threadId;
  if (result.routedBy === "home" ? !joined : result.routedBy !== "start")
    throw new ApiError("invalid", "The result does not match how this delivery was routed.");
  if ((result.routedBy === "home") !== (result.target.threadId === joined))
    throw new ApiError("invalid", "The result names a different thread.");
}
