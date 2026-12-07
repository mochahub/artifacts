import {
  type ArtifactHome,
  CONNECTOR_STALE_MS,
  type Connector,
  DELIVERY_QUIET_MS,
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
export const threadLink = (ref: T3Ref) =>
  `https://app.t3.codes/threads/${encodeURIComponent(ref.environmentId)}/${encodeURIComponent(ref.threadId)}`;

export function connectorView(machine: Machine, now: Date): Connector {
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
  };
}

export const ownMachines = (db: Deps["db"] | Tx, orgId: string, personId: string) =>
  db
    .select()
    .from(connectors)
    .where(and(eq(connectors.orgId, orgId), eq(connectors.personId, personId), isNull(connectors.revokedAt)))
    .orderBy(desc(connectors.lastSeenAt));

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

export async function enqueueComment(
  tx: Tx,
  caller: Caller,
  thread: { orgId: string; artifactId: string; n: number },
  artifact: LoadedArtifact,
  now: Date,
) {
  if (caller.kind !== "person" && caller.kind !== "guest") return;
  const status =
    caller.kind === "person" && isMemberOrUp(caller.person) && mayComment(caller, artifact, false)
      ? "pending"
      : "held";
  const readyAt = new Date(now.getTime() + DELIVERY_QUIET_MS);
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
        readyAt,
        updatedAt: now,
      },
    });
}
