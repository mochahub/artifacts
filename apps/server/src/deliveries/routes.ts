import { type DeliveryState, T3Ref } from "@artifacts/schema";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import type { LoadedArtifact } from "../auth/access.ts";
import type { Caller } from "../auth/caller.ts";
import { isMemberOrUp, mayComment } from "../auth/can.ts";
import { lockArtifact } from "../db/locks.ts";
import { artifacts, deliveries } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { isUuid } from "../http/params.ts";
import { artifactParam } from "../http/resources.ts";
import type { Routes } from "../http/routes.ts";
import { connectorRoutes, notFound } from "./connectors.ts";
import { dispatch } from "./dispatcher.ts";
import {
  type Delivery,
  latestOrigin,
  type Machine,
  noAgent,
  online,
  ownMachines,
  type Person,
  readableMachines,
  setHome,
  startingThread,
  stillWriting,
  threadLink,
} from "./service.ts";
import { startRoutes } from "./start.ts";

const ChangeHome = z.union([T3Ref, z.strictObject({ threadId: z.enum(["new", "none"]) })]);
const Answer = z.strictObject({ threadId: T3Ref.shape.threadId });

function person(caller: Caller): Person {
  if (caller.kind === "person" || caller.kind === "cliToken") return caller;
  throw new ApiError("forbidden", "Sign in to change delivery settings.");
}

const mayChange = (caller: Person, artifact: LoadedArtifact) =>
  isMemberOrUp(caller.person) && mayComment(caller, artifact, false);

function deliveryMember(caller: Caller, artifact: LoadedArtifact): Person {
  const signedIn = person(caller);
  if (!mayChange(signedIn, artifact))
    throw new ApiError("forbidden", "Only members with comment access can change delivery settings.");
  return signedIn;
}

export function deliveryRoutes(routes: Routes, deps: Deps) {
  connectorRoutes(routes, deps);
  startRoutes(routes, deps);
  const { db, clock } = deps;
  const read = { action: "artifact.read", resource: artifactParam(deps) } as const;
  // Sending now should not wait for the 10-second dispatcher tick: hand the batch to the
  // connector's long poll straight away. The tick still covers it if this one misses the lock.
  async function dispatchNow(orgId: string) {
    try {
      await dispatch(deps, orgId);
    } catch (error) {
      deps.log.error("delivery dispatch failed", { error: String(error) });
    }
  }
  const write = { ...read, action: "artifact.comment", writes: true } as const;

  async function state(resource: LoadedArtifact, caller: Person): Promise<DeliveryState> {
    const { row } = resource;
    const now = clock.now();
    const [machines, own, active, finished, disabled] = await Promise.all([
      readableMachines(db, resource, now, { live: false }),
      ownMachines(db, row.orgId, caller.person.id),
      db
        .select()
        .from(deliveries)
        .where(
          and(
            eq(deliveries.artifactId, row.id),
            inArray(deliveries.status, ["pending", "held", "waiting", "routing", "asking"]),
          ),
        )
        .orderBy(desc(deliveries.createdAt), desc(deliveries.id)),
      db
        .select()
        .from(deliveries)
        .where(
          and(eq(deliveries.artifactId, row.id), inArray(deliveries.status, ["sent", "failed", "cancelled"])),
        )
        .orderBy(desc(deliveries.updatedAt))
        .limit(1),
      noAgent(db, row.id),
    ]);
    const machine = machines.find(
      (m) =>
        m.environmentId === row.home?.environmentId && m.personId === (row.home?.personId ?? row.publisherId),
    );
    const pending = active.find(
      (d) =>
        d.kind === "comments" && (d.status === "pending" || d.status === "waiting" || d.status === "routing"),
    );
    const held = active.find((d) => d.status === "held");
    const asking = active.find((d) => d.status === "asking");
    const last = finished[0];
    const lastMachine = machines.find((m) => m.id === last?.connectorId);
    const receipt = last?.result?.outcome === "sent" ? last.result : null;
    return {
      home: row.home && {
        ...row.home,
        title:
          machine?.threads.find((thread) => thread.threadId === row.home?.threadId)?.title || row.home.title,
        link: threadLink(row.home),
        machine: machine?.label ?? null,
        online: !!machine && online(machine, now),
      },
      connected: own.length > 0 || machines.some((m) => m.personId === row.publisherId),
      disabled,
      starting: active.some((d) => d.kind === "start"),
      pending:
        (pending && {
          id: pending.id,
          count: pending.commentCount,
          readyAt: pending.readyAt.toISOString(),
          hold: pending.status === "pending" && pending.hold,
          status: pending.status,
        }) ||
        null,
      held: (held && { id: held.id, count: held.commentCount }) || null,
      // The candidates are other threads on someone's machine, so only whoever may choose one sees them.
      asking:
        asking?.result?.outcome === "ask"
          ? { id: asking.id, candidates: mayChange(caller, resource) ? asking.result.candidates : [] }
          : null,
      last: last
        ? {
            status: last.status,
            at: last.updatedAt.toISOString(),
            link: last.status === "sent" && last.target ? threadLink(last.target) : null,
            title:
              lastMachine?.threads.find((thread) => thread.threadId === last.target?.threadId)?.title ||
              receipt?.title ||
              null,
            machine: lastMachine?.label ?? null,
            delivery: receipt?.delivery ?? null,
          }
        : null,
    };
  }

  routes.get("/api/artifacts/:id/deliveries", read, async (c) =>
    c.json(await state(c.var.resource, person(c.var.caller))),
  );

  routes.get("/api/artifacts/:id/home/candidates", write, async (c) => {
    const { resource } = c.var;
    const caller = person(c.var.caller);
    const { row } = resource;
    const [machines, { repo }] = await Promise.all([
      ownMachines(db, row.orgId, caller.person.id),
      latestOrigin(db, row),
    ]);
    const home = row.home;
    const candidates = machines.flatMap((machine) =>
      machine.threads.map((thread) => ({
        ...thread,
        environmentId: machine.environmentId,
        machine: machine.label as string | null,
        home: home?.environmentId === machine.environmentId && home.threadId === thread.threadId,
      })),
    );
    candidates.sort(
      (a, b) =>
        Number(b.home) - Number(a.home) ||
        Number(!!repo && b.repo === repo) - Number(!!repo && a.repo === repo) ||
        Number(a.settled) - Number(b.settled) ||
        (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0),
    );
    if (home && !candidates.some((candidate) => candidate.home)) {
      candidates.unshift({
        environmentId: home.environmentId,
        threadId: home.threadId,
        title: home.title ?? "Current thread",
        machine: null,
        home: true,
        updatedAt: home.setAt,
        projectId: "",
        settled: false,
        status: "",
      });
    }
    return c.json(candidates);
  });

  async function changeHome(
    resource: LoadedArtifact,
    caller: Person,
    change: z.infer<typeof ChangeHome>,
    askingId?: string,
  ) {
    const now = clock.now();
    await db.transaction(async (tx) => {
      await lockArtifact(tx, resource.id, "threads");
      const [artifact] = await tx.select().from(artifacts).where(eq(artifacts.id, resource.id));
      if (!artifact || artifact.deletedAt) throw notFound();
      if (artifact.archivedAt)
        throw new ApiError("read_only", "This artifact is archived, so it's read-only.");
      const [asking] = askingId
        ? await tx
            .select()
            .from(deliveries)
            .where(
              and(
                eq(deliveries.id, askingId),
                eq(deliveries.artifactId, resource.id),
                eq(deliveries.status, "asking"),
              ),
            )
        : [];
      if (askingId && !asking) throw notFound();
      const previous = artifact.home;
      const own = await ownMachines(tx, artifact.orgId, caller.person.id);
      const available = await readableMachines(tx, resource, now, { live: false });
      const askMachine = available.find((m) => m.id === asking?.connectorId);
      const update = (row: Delivery, patch: Partial<Delivery>) =>
        tx
          .update(deliveries)
          .set({ ...patch, updatedAt: now })
          .where(eq(deliveries.id, row.id));
      if (!("environmentId" in change) && change.threadId === "none") {
        await setHome(tx, resource, caller, null, now);
        await tx
          .update(deliveries)
          .set({ status: "cancelled", updatedAt: now })
          .where(
            and(
              eq(deliveries.artifactId, resource.id),
              eq(deliveries.kind, "comments"),
              inArray(deliveries.status, ["pending", "routing", "waiting", "asking"]),
              isNull(deliveries.claimedAt),
            ),
          );
        return;
      }
      if (!("environmentId" in change)) {
        if (caller.kind !== "person") throw new ApiError("forbidden", "Sign in to start a new thread.");
        if (asking && !own.some((m) => m.id === asking.connectorId))
          throw new ApiError("forbidden", "Only the assigned connector's owner can start a new thread.");
        if (await startingThread(tx, resource.id))
          throw new ApiError("conflict", "A T3 thread is already starting for this artifact.");
        const machine =
          askMachine ??
          own.find((m) => m.environmentId === previous?.environmentId && m.projects.length) ??
          own.find((m) => online(m, now) && m.projects.length);
        const oldThread = machine?.threads.find(
          (t) => previous?.environmentId === machine.environmentId && t.threadId === previous.threadId,
        );
        const t3ProjectId = oldThread?.projectId ?? machine?.projects[0]?.id;
        if (!machine || !t3ProjectId)
          throw new ApiError("conflict", "Connect a T3 machine with a project first.");
        await setHome(tx, resource, caller, null, now, true);
        const start = {
          kind: "start",
          target: previous ? { environmentId: previous.environmentId, threadId: previous.threadId } : null,
          connectorId: machine.id,
          status: "pending",
          readyAt: now,
          requestedBy: caller.person.id,
          payload: { prompt: "", t3ProjectId, type: artifact.type },
        } as const;
        if (asking) await update(asking, { ...start, attempts: 0 });
        else
          await tx.insert(deliveries).values({
            id: Bun.randomUUIDv7(),
            ...start,
            orgId: artifact.orgId,
            artifactId: artifact.id,
            createdAt: now,
            updatedAt: now,
          });
        return;
      }
      const machine: Machine | undefined = asking
        ? askMachine
        : own.find((m) => m.environmentId === change.environmentId);
      const candidate =
        asking?.result?.outcome === "ask"
          ? asking.result.candidates.find((item) => item.threadId === change.threadId)
          : machine?.threads.find((item) => item.threadId === change.threadId);
      if (!machine || machine.environmentId !== change.environmentId || (asking && !candidate))
        throw notFound();
      await setHome(
        tx,
        resource,
        caller,
        {
          ...change,
          title: candidate?.title,
          setBy: "person",
          setAt: now.toISOString(),
          personId: caller.person.id,
        },
        now,
      );
      if (asking)
        await update(asking, {
          target: change,
          connectorId: machine.id,
          status: "routing",
          readyAt: now,
          attempts: 0,
        });
    });
  }

  routes.put("/api/artifacts/:id/home", write, async (c) => {
    await changeHome(
      c.var.resource,
      deliveryMember(c.var.caller, c.var.resource),
      await parseBody(c, ChangeHome),
    );
    return c.json({ ok: true });
  });

  routes.post("/api/artifacts/:id/deliveries/send", write, async (c) => {
    deliveryMember(c.var.caller, c.var.resource);
    const now = clock.now();
    await db
      .update(deliveries)
      .set({ readyAt: now, hold: false, updatedAt: now })
      .where(
        and(
          eq(deliveries.artifactId, c.var.resource.id),
          eq(deliveries.kind, "comments"),
          inArray(deliveries.status, ["pending", "waiting"]),
        ),
      );
    await dispatchNow(c.var.resource.row.orgId);
    return c.json({ ok: true });
  });

  // An open comment or reply box with text in it (16). Guests' comments wait for a member anyway.
  routes.post("/api/artifacts/:id/deliveries/writing", write, async (c) => {
    const caller = c.var.caller;
    if (caller.kind === "person" && isMemberOrUp(caller.person) && mayComment(caller, c.var.resource, false))
      await db.transaction((tx) => stillWriting(tx, caller.person.id, c.var.resource.id, clock.now()));
    return c.json({ ok: true });
  });

  routes.post("/api/artifacts/:id/deliveries/:delivery/release", write, async (c) => {
    const caller = deliveryMember(c.var.caller, c.var.resource);
    if (caller.kind !== "person") throw new ApiError("forbidden", "Sign in to release held comments.");
    const id = c.req.param("delivery");
    if (!isUuid(id)) throw notFound();
    const artifactId = c.var.resource.id;
    const now = clock.now();
    await db.transaction(async (tx) => {
      await lockArtifact(tx, artifactId, "threads");
      const [held] = await tx
        .select()
        .from(deliveries)
        .where(
          and(eq(deliveries.artifactId, artifactId), eq(deliveries.id, id), eq(deliveries.status, "held")),
        );
      if (!held) throw notFound();
      const [pending] = await tx
        .select()
        .from(deliveries)
        .where(
          and(
            eq(deliveries.artifactId, artifactId),
            eq(deliveries.status, "pending"),
            eq(deliveries.kind, "comments"),
          ),
        );
      if (pending) {
        await tx
          .update(deliveries)
          .set({
            threadNs: [...pending.threadNs, ...held.threadNs],
            commentCount: pending.commentCount + held.commentCount,
            requestedBy: null,
            readyAt: now,
            hold: false,
            updatedAt: now,
          })
          .where(eq(deliveries.id, pending.id));
        await tx.delete(deliveries).where(eq(deliveries.id, held.id));
      } else {
        await tx
          .update(deliveries)
          .set({ status: "pending", readyAt: now, updatedAt: now })
          .where(eq(deliveries.id, held.id));
      }
    });
    await dispatchNow(c.var.resource.row.orgId);
    return c.json({ ok: true });
  });

  routes.post("/api/artifacts/:id/deliveries/:delivery/answer", write, async (c) => {
    const { resource } = c.var;
    const caller = deliveryMember(c.var.caller, resource);
    const id = c.req.param("delivery");
    if (!isUuid(id)) throw notFound();
    const { threadId } = await parseBody(c, Answer);
    if (threadId === "new" || threadId === "none") {
      await changeHome(resource, caller, { threadId }, id);
    } else {
      const [asking] = await db
        .select()
        .from(deliveries)
        .where(
          and(eq(deliveries.id, id), eq(deliveries.artifactId, resource.id), eq(deliveries.status, "asking")),
        );
      const machine = (await readableMachines(db, resource, clock.now(), { live: false })).find(
        (m) => m.id === asking?.connectorId,
      );
      if (!machine) throw notFound();
      await changeHome(resource, caller, { environmentId: machine.environmentId, threadId }, id);
    }
    return c.json({ ok: true });
  });
}
