import {
  type ArtifactHome,
  CONNECTOR_STALE_MS,
  type Connector,
  DELIVERY_QUIET_MS,
  MINUTE_MS,
  type T3Ref,
} from "@artifacts/schema";
import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { LoadedArtifact } from "../auth/access.ts";
import type { Caller } from "../auth/caller.ts";
import { can, isMemberOrUp, mayComment } from "../auth/can.ts";
import type { Tx } from "../db/index.ts";
import { activity, artifacts, connectors, deliveries, people, tokens, versions } from "../db/schema.ts";
import type { Deps } from "../deps.ts";

export type Delivery = typeof deliveries.$inferSelect;
export type Machine = typeof connectors.$inferSelect;
export type Person = Extract<Caller, { kind: "person" | "cliToken" }>;
export const connectorCutoff = (now: Date) => new Date(now.getTime() - CONNECTOR_STALE_MS);
export const online = (machine: Machine, now: Date) =>
  !machine.revokedAt && machine.lastSeenAt > connectorCutoff(now);
/** A claim older than this is over: its machine went quiet before it said what happened. */
export const leaseCutoff = (now: Date) => new Date(now.getTime() - 5 * MINUTE_MS);
export const threadLink = (ref: T3Ref) =>
  `https://app.t3.codes/threads/${encodeURIComponent(ref.environmentId)}/${encodeURIComponent(ref.threadId)}`;

/** The Delegate sheet and dispatch try machines in the same order. */
export const jobMachineOrder = [
  sql`${connectors.firstAt} desc nulls last`,
  connectors.createdAt,
  connectors.id,
];

/** Only show a preference if this person chose a machine. */
export const firstMachine = (machines: Machine[]) => (machines[0]?.firstAt ? machines[0].id : null);

export function connectorView(machine: Machine, now: Date, first?: string | null): Connector {
  const { id, environmentId, label, platform, version, serverOrigin, projects, lastSeenAt } = machine;
  return {
    id,
    environmentId,
    label,
    platform,
    version,
    serverOrigin,
    projects,
    online: online(machine, now),
    lastSeenAt: lastSeenAt.toISOString(),
    runsJobs: machine.runsJobs,
    ...(first === undefined ? {} : { first: machine.id === first }),
  };
}

export const ownMachines = (
  db: Deps["db"] | Tx,
  orgId: string,
  personId: string,
  order: "recent" | "jobs" = "recent",
) =>
  db
    .select()
    .from(connectors)
    .where(and(eq(connectors.orgId, orgId), eq(connectors.personId, personId), isNull(connectors.revokedAt)))
    .orderBy(...(order === "jobs" ? jobMachineOrder : [desc(connectors.lastSeenAt)]));

/** Check a connector against the token and access it would use to read the review. */
export async function readableMachines(
  db: Deps["db"] | Tx,
  resource: LoadedArtifact,
  now: Date,
  { live = true }: { live?: boolean } = {},
) {
  const { row } = resource;
  const matches = await db
    .select({ machine: connectors, person: people, token: tokens })
    .from(connectors)
    .innerJoin(people, eq(people.id, connectors.personId))
    .innerJoin(tokens, eq(tokens.id, connectors.tokenId))
    .where(
      and(
        eq(connectors.orgId, row.orgId),
        isNull(connectors.revokedAt),
        live ? gt(connectors.lastSeenAt, connectorCutoff(now)) : undefined,
        isNull(people.removedAt),
        isNull(tokens.revokedAt),
        or(isNull(tokens.expiresAt), gt(tokens.expiresAt, now)),
        eq(tokens.kind, "cli"),
      ),
    )
    .orderBy(desc(connectors.lastSeenAt), connectors.id);
  return matches.flatMap(({ machine, person, token }) =>
    can({ kind: "cliToken", person, tokenId: token.id, scopes: token.scopes }, "artifact.read", resource)
      ? [machine]
      : [],
  );
}

export async function latestOrigin(db: Deps["db"] | Tx, row: LoadedArtifact["row"]) {
  const [version] = await db
    .select({ origin: versions.origin, summary: versions.summary })
    .from(versions)
    .where(and(eq(versions.artifactId, row.id), eq(versions.n, row.latestVersion)));
  return { repo: version?.origin?.repo ?? null, summary: version?.summary ?? null };
}

export async function noAgent(db: Deps["db"] | Tx, artifactId: string) {
  const [change] = await db
    .select({ payload: activity.payload })
    .from(activity)
    .where(
      and(
        eq(activity.artifactId, artifactId),
        eq(activity.kind, "shared"),
        sql`${activity.payload} ? 'deliveryHome'`,
      ),
    )
    .orderBy(desc(activity.createdAt), desc(activity.id))
    .limit(1);
  return change?.payload.deliveryHome === "none";
}

export async function startingThread(tx: Tx, artifactId: string) {
  const [start] = await tx
    .select({ id: deliveries.id })
    .from(deliveries)
    .where(
      and(
        eq(deliveries.artifactId, artifactId),
        eq(deliveries.kind, "start"),
        inArray(deliveries.status, ["pending", "waiting", "routing"]),
      ),
    )
    .limit(1);
  return !!start;
}

export async function setHome(
  tx: Tx,
  resource: LoadedArtifact,
  caller: Person,
  home: ArtifactHome | null,
  now: Date,
  starting = false,
) {
  await tx.update(artifacts).set({ home }).where(eq(artifacts.id, resource.id));
  // 0026 has no dedicated activity kind for changes to where the review is shared.
  await tx.insert(activity).values({
    id: Bun.randomUUIDv7(),
    orgId: resource.row.orgId,
    artifactId: resource.id,
    projectId: resource.projectId,
    actorPersonId: caller.person.id,
    kind: "shared",
    payload: { deliveryHome: starting ? "new" : (home ?? "none") },
    createdAt: now,
  });
}

/** A person's choice of when their comments go (16): the default unless they picked another. */
export async function commentDelivery(tx: Pick<Tx, "select">, personId: string) {
  const [row] = await tx
    .select({ minutes: people.commentSendMinutes, hold: people.commentHold })
    .from(people)
    .where(eq(people.id, personId));
  return { minutes: row?.minutes ?? DELIVERY_QUIET_MS / MINUTE_MS, hold: row?.hold ?? false };
}

export async function enqueueComment(
  tx: Tx,
  caller: Caller,
  thread: { orgId: string; artifactId: string; n: number },
  artifact: LoadedArtifact,
  now: Date,
) {
  if (caller.kind !== "person" && caller.kind !== "guest") return;
  const member =
    caller.kind === "person" && isMemberOrUp(caller.person) && mayComment(caller, artifact, false);
  const status = member ? "pending" : "held";
  const choice = member
    ? await commentDelivery(tx, caller.person.id)
    : { minutes: DELIVERY_QUIET_MS / MINUTE_MS, hold: false };
  const readyAt = new Date(now.getTime() + choice.minutes * MINUTE_MS);
  await tx
    .insert(deliveries)
    .values({
      id: Bun.randomUUIDv7(),
      orgId: thread.orgId,
      artifactId: thread.artifactId,
      kind: "comments",
      status,
      threadNs: [thread.n],
      commentCount: 1,
      requestedBy: caller.kind === "person" ? caller.person.id : null,
      readyAt,
      hold: choice.hold,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [deliveries.artifactId, deliveries.status],
      targetWhere: sql`kind = 'comments' and status in ('pending', 'held')`,
      set: {
        threadNs: sql`array_append(${deliveries.threadNs}, ${thread.n}::integer)`,
        commentCount: sql`${deliveries.commentCount} + 1`,
        requestedBy: sql`case when ${deliveries.requestedBy} = ${caller.kind === "person" ? caller.person.id : null}::uuid then ${deliveries.requestedBy} else null end`,
        // The longest wait in the batch wins, and one person holding theirs holds the batch:
        // nobody's comments go before the moment they chose.
        readyAt: sql`greatest(${deliveries.readyAt}, excluded.ready_at)`,
        hold: sql`${deliveries.hold} or excluded.hold`,
        updatedAt: now,
      },
    });
}

/**
 * A person is still writing a comment or reply (16): push the batch's send time back by
 * their wait, so the comments already posted don't go without the one in the box.
 */
export async function stillWriting(tx: Tx, personId: string, artifactId: string, now: Date) {
  const { minutes } = await commentDelivery(tx, personId);
  const later = new Date(now.getTime() + minutes * MINUTE_MS);
  await tx
    .update(deliveries)
    .set({ readyAt: sql`greatest(${deliveries.readyAt}, ${later.toISOString()}::timestamptz)` })
    .where(
      and(
        eq(deliveries.artifactId, artifactId),
        eq(deliveries.kind, "comments"),
        eq(deliveries.status, "pending"),
        eq(deliveries.hold, false),
      ),
    );
}
