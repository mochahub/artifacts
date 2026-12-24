import { hkdfSync } from "node:crypto";
import type {
  AccessAdded,
  ArtifactAccess,
  ShareLinkCreated,
  ShareLinkPreview,
  ShareLinkState,
} from "@artifacts/schema";
import {
  AddAccess,
  CreateShareLink,
  DAY_MS,
  GuestName,
  HOUR_MS,
  OG_IMAGE,
  ShareWithTeam,
} from "@artifacts/schema";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getCookie } from "hono/cookie";
import { can, effective } from "../auth/can.ts";
import { createInvite, findPersonByEmail } from "../auth/invites.ts";
import { findLiveLink, isLiveLink } from "../auth/links.ts";
import { lockLiveCaller } from "../auth/live.ts";
import { randomSecret, sha256 } from "../auth/secrets.ts";
import { GUEST_COOKIE, isSecureRequest, personView, setSessionCookie } from "../auth/sessions.ts";
import { inTx } from "../db/index.ts";
import { lockArtifact } from "../db/locks.ts";
import {
  activity,
  artifactAccess,
  artifactTeamAccess,
  frames,
  guestLinks,
  guests,
  people,
  projectAccess,
  projects,
  shareLinks,
  teamMembers,
  teams,
  versions,
} from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { isUuid } from "../http/params.ts";
import { artifactParam } from "../http/resources.ts";
import { type ApiContext, type Routes, requireCan } from "../http/routes.ts";
import { blobKey } from "../layout.ts";
import { decryptProviderKey, encryptProviderKey, type KeyEnvelope } from "../librarian/keys.ts";

const GUEST_DAYS = 90;
const EXPIRES = { "1d": DAY_MS, "7d": 7 * DAY_MS, "30d": 30 * DAY_MS };

export function sharingRoutes(routes: Routes, deps: Deps) {
  const { db, env, clock, limits } = deps;
  const artifact = artifactParam(deps);

  routes.get("/api/artifacts/:id/access", { action: "artifact.share", resource: artifact }, async (c) => {
    const resource = c.var.resource;
    const { id } = resource;
    const orgId = c.var.org.id;
    const now = clock.now();
    const directory = can(c.var.caller, "people.search", { type: "org" });
    const [added, links, granted, spaceTeams] = await Promise.all([
      db
        .select({ person: people, permission: artifactAccess.permission })
        .from(artifactAccess)
        .innerJoin(people, eq(people.id, artifactAccess.personId))
        .where(and(eq(artifactAccess.artifactId, id), isNull(people.removedAt)))
        .orderBy(asc(people.name)),
      db
        .select()
        .from(shareLinks)
        .where(and(eq(shareLinks.artifactId, id), isNull(shareLinks.revokedAt))),
      db
        .select({
          team: teams,
          permission: artifactTeamAccess.permission,
          viaToken: artifactTeamAccess.viaToken,
          members: sql<number>`(
            select count(*)::int from ${teamMembers}
            inner join ${people} on ${people.id} = ${teamMembers.personId}
            where ${teamMembers.teamId} = ${teams.id} and ${people.removedAt} is null
          )`,
        })
        .from(artifactTeamAccess)
        .innerJoin(teams, eq(teams.id, artifactTeamAccess.teamId))
        .where(eq(artifactTeamAccess.artifactId, id))
        .orderBy(asc(teams.name)),
      directory && resource.visibility === "org"
        ? db
            .select({
              id: teams.id,
              slug: teams.slug,
              name: teams.name,
              permission: projectAccess.permission,
            })
            .from(projectAccess)
            .innerJoin(teams, eq(teams.id, projectAccess.teamId))
            .where(eq(projectAccess.projectId, resource.projectId))
            .orderBy(asc(teams.name))
        : [],
    ]);
    // Everyone who holds it some other way, with the reason. `effective` is what can() reads, so the
    // sheet can't say anything different from what happens.
    const [place] = await db.select().from(projects).where(eq(projects.id, resource.projectId)).limit(1);
    const direct = new Set(added.map(({ person }) => person.id));
    const inheritedIds = resource.inherited.map((row) => row.personId).filter((who) => !direct.has(who));
    // This is the directory by another route, so it stays where search is: in a browser, for members.
    const others = !directory
      ? []
      : await db
          .select()
          .from(people)
          .where(
            and(
              eq(people.orgId, orgId),
              isNull(people.removedAt),
              or(
                inheritedIds.length > 0 ? inArray(people.id, inheritedIds) : undefined,
                eq(people.id, resource.publisherId),
                inArray(people.role, ["owner", "admin"]),
              ),
            ),
          )
          .orderBy(asc(people.name));
    return c.json({
      people: added.map(({ person, permission }) => ({
        ...personView(person),
        permission,
      })),
      teams: granted.map(({ team, permission, viaToken, members }) => ({
        id: team.id,
        slug: team.slug,
        name: team.name,
        permission,
        viaToken,
        members,
      })),
      spaceTeams: spaceTeams.map(({ permission, ...team }) => ({
        ...team,
        permission:
          permission === "publish" || permission === "edit"
            ? resource.inWiki
              ? "edit"
              : "comment"
            : permission,
      })),
      inherited: others
        .filter((person) => !direct.has(person.id) || person.id === resource.publisherId)
        .map((person) => {
          const row = resource.inherited.find((entry) => entry.personId === person.id);
          const staff = person.role === "owner" || person.role === "admin";
          const level = effective(person, resource);
          return {
            ...personView(person),
            level,
            via: person.id === resource.publisherId ? "publisher" : staff ? "role" : "grant",
            sources: staff
              ? []
              : (row?.sources ?? []).map((source) =>
                  source.kind === "team"
                    ? { kind: "team", slug: source.slug, name: source.name }
                    : source.team
                      ? { kind: "team", slug: source.team.slug, name: source.team.name }
                      : { kind: "project", slug: place?.slug ?? "", name: place?.name ?? "" },
                ),
            fromSpace: !staff && row?.sources.some((source) => source.kind === "project"),
            capped: row !== undefined && level !== row.level,
          };
        }),
      project: place ? { slug: place.slug, name: place.name, restricted: place.restricted } : null,
      /** Links and outside invites: in a restricted project they'd undo the restriction, so they take `manage`. */
      canShareOutside: can(c.var.caller, "artifact.share_outside", resource),
      linkSharing: c.var.org.settings.linkSharing,
      links: links
        .filter((link) => isLiveLink(link, now))
        .map((link) => ({
          id: link.id,
          permission: link.permission,
          expiresAt: link.expiresAt?.toISOString() ?? null,
          createdAt: link.createdAt.toISOString(),
        })),
    } satisfies ArtifactAccess);
  });

  routes.post(
    "/api/artifacts/:id/access",
    { action: "artifact.share", resource: artifact, writes: true },
    async (c) => {
      const resource = c.var.resource;
      const caller = c.var.caller;
      const { email, permission } = await parseBody(c, AddAccess);
      const orgId = c.var.org.id;
      const me = caller.person;
      const person = await findPersonByEmail(db, orgId, email);
      const isMember = person && ["owner", "admin", "member"].includes(person.role);
      if (permission === "publish" && !isMember) {
        throw new ApiError("invalid", "Only members of the organization can publish.");
      }
      // Editing is granted by a person in a browser, never by a token, and only to members (13), so an
      // invite can't carry it either. Checked before anything is written.
      if (permission === "edit" && caller.kind !== "person") {
        throw new ApiError("forbidden", "Only a person can let someone edit. Use the Share sheet.");
      }
      if (permission === "edit" && !isMember) {
        throw new ApiError("invalid", "Only members of the organization can edit.");
      }
      if (!person || person.role === "outside") requireCan(caller, "artifact.share_outside", resource);
      const now = clock.now();
      await db.insert(activity).values({
        id: Bun.randomUUIDv7(),
        orgId,
        artifactId: resource.id,
        actorPersonId: me.id,
        kind: "shared",
        payload: { permission },
        createdAt: now,
      });
      // Access a token hands out can comment but not decide or resolve, until a person grants it
      // again (04). A person's grant, new or a change in the Share sheet, is that confirmation.
      const viaToken = caller.kind !== "person";
      if (person) {
        await db
          .insert(artifactAccess)
          .values({
            artifactId: resource.id,
            orgId,
            personId: person.id,
            permission,
            grantedBy: me.id,
            viaToken,
          })
          .onConflictDoUpdate({
            target: [artifactAccess.artifactId, artifactAccess.personId],
            set: {
              permission,
              grantedBy: me.id,
              // A token repeating the grant leaves a person's confirmation alone; changing it is unconfirmed.
              viaToken: viaToken
                ? sql`case when ${artifactAccess.permission} = ${permission} then ${artifactAccess.viaToken} else true end`
                : false,
            },
          });
        return c.json({ added: { id: person.id, name: person.name, permission } } satisfies AccessAdded);
      }
      const { url } = await db.transaction(async (tx) => {
        await lockLiveCaller(tx, caller, clock.now());
        return createInvite(inTx(deps, tx), {
          orgId,
          kind: "artifact",
          email,
          role: "outside",
          artifactId: resource.id,
          permission,
          viaToken,
          createdBy: me.id,
        });
      });
      return c.json({ url } satisfies AccessAdded);
    },
  );

  routes.delete(
    "/api/artifacts/:id/access/:personId",
    { action: "artifact.share", resource: artifact, writes: true },
    async (c) => {
      const resource = c.var.resource;
      const removed = isUuid(c.req.param("personId"))
        ? await db
            .delete(artifactAccess)
            .where(
              and(
                eq(artifactAccess.artifactId, resource.id),
                eq(artifactAccess.personId, c.req.param("personId") as string),
              ),
            )
            .returning({ id: artifactAccess.personId })
        : [];
      if (removed.length === 0) throw new ApiError("not_found", "Not found.");
      return c.json({ ok: true });
    },
  );

  /** A team on one artifact. Tokens can do it too, up to `comment`, marked as a person's to confirm (04). */
  routes.put(
    "/api/artifacts/:id/teams/:teamId",
    { action: "artifact.share", resource: artifact, writes: true },
    async (c) => {
      const resource = c.var.resource;
      const caller = c.var.caller;
      const { permission } = await parseBody(c, ShareWithTeam);
      const viaToken = caller.kind !== "person";
      if (viaToken && permission === "publish") {
        throw new ApiError("forbidden", "Only a person can let a team publish. Use the Share sheet.");
      }
      if (viaToken && permission === "edit") {
        throw new ApiError("forbidden", "Only a person can let a team edit. Use the Share sheet.");
      }
      const orgId = c.var.org.id;
      const teamId = c.req.param("teamId");
      const [team] = isUuid(teamId)
        ? await db
            .select()
            .from(teams)
            .where(and(eq(teams.orgId, orgId), eq(teams.id, teamId)))
            .limit(1)
        : [];
      if (!team) throw new ApiError("not_found", "Not found.");
      // Someone outside in the team would get in by this route too, so it's the same rule as adding them.
      const [outsider] = await db
        .select({ id: people.id })
        .from(teamMembers)
        .innerJoin(people, eq(people.id, teamMembers.personId))
        .where(and(eq(teamMembers.teamId, team.id), eq(people.role, "outside"), isNull(people.removedAt)))
        .limit(1);
      if (outsider) requireCan(caller, "artifact.share_outside", resource);
      const me = caller.person;
      await db
        .insert(artifactTeamAccess)
        .values({
          artifactId: resource.id,
          teamId: team.id,
          orgId,
          permission,
          grantedBy: me.id,
          viaToken,
          createdAt: clock.now(),
        })
        .onConflictDoUpdate({
          target: [artifactTeamAccess.artifactId, artifactTeamAccess.teamId],
          set: {
            permission,
            grantedBy: me.id,
            viaToken: viaToken
              ? sql`case when ${artifactTeamAccess.permission} = ${permission} then ${artifactTeamAccess.viaToken} else true end`
              : false,
          },
        });
      await db.insert(activity).values({
        id: Bun.randomUUIDv7(),
        orgId,
        artifactId: resource.id,
        actorPersonId: me.id,
        kind: "shared",
        payload: { permission, team: team.name },
        createdAt: clock.now(),
      });
      return c.json({ team: { id: team.id, name: team.name, permission } });
    },
  );

  routes.delete(
    "/api/artifacts/:id/teams/:teamId",
    { action: "artifact.share", resource: artifact, writes: true },
    async (c) => {
      const resource = c.var.resource;
      const removed = isUuid(c.req.param("teamId"))
        ? await db
            .delete(artifactTeamAccess)
            .where(
              and(
                eq(artifactTeamAccess.artifactId, resource.id),
                eq(artifactTeamAccess.teamId, c.req.param("teamId") as string),
              ),
            )
            .returning({ id: artifactTeamAccess.teamId })
        : [];
      if (removed.length === 0) throw new ApiError("not_found", "Not found.");
      return c.json({ ok: true });
    },
  );

  const primary = (id: string) =>
    and(eq(shareLinks.artifactId, id), eq(shareLinks.primary, true), isNull(shareLinks.revokedAt));
  const linkPolicy = { action: "artifact.share", resource: artifact } as const;
  const linkWrite = { ...linkPolicy, writes: true } as const;
  // The deployment's required secret also protects content tokens. Derive a separate key for share links.
  const ring = {
    active: "share-v1",
    keys: new Map([["share-v1", Buffer.from(hkdfSync("sha256", env.sessionSecret, "", "share-link", 32))]]),
  };
  const linkContext = (row: { orgId: string; id: string }) => `share-link:${row.orgId}:${row.id}`;
  type LinkRow = typeof shareLinks.$inferSelect;
  type LinkInput = typeof CreateShareLink._output;

  function linkView(row: LinkRow): NonNullable<ShareLinkState["link"]> {
    if (!row.tokenEnc || (row.permission !== "view" && row.permission !== "comment")) {
      throw new Error("Invalid primary share link");
    }
    const envelope = JSON.parse(row.tokenEnc) as KeyEnvelope;
    let token: Buffer | null = null;
    try {
      token = decryptProviderKey(envelope, linkContext(row), 1, ring);
    } catch {
      // Stored under an earlier SESSION_SECRET. The link still opens, but only a reset can show one again.
    }
    try {
      return {
        url: token && `${env.publicUrl}/s/${token.toString()}`,
        permission: row.permission,
        expiresAt: row.expiresAt?.toISOString() ?? null,
      };
    } finally {
      token?.fill(0);
    }
  }

  routes.get("/api/artifacts/:id/link", linkPolicy, async (c) => {
    const { resource, caller, org } = c.var;
    const now = clock.now();
    const rows = await db
      .select()
      .from(shareLinks)
      .where(and(eq(shareLinks.artifactId, resource.id), isNull(shareLinks.revokedAt)))
      .orderBy(asc(shareLinks.createdAt));
    const live = rows.filter((row) => isLiveLink(row, now));
    const row = live.find((row) => row.primary);
    return c.json({
      link:
        row && org.settings.linkSharing && can(caller, "artifact.share_outside", resource)
          ? linkView(row)
          : null,
      legacy: live
        .filter((row) => !row.primary)
        .map(({ id, permission, expiresAt }) => ({
          id,
          permission,
          expiresAt: expiresAt?.toISOString() ?? null,
        })),
    } satisfies ShareLinkState);
  });

  async function savePrimary(artifactId: string, orgId: string, createdBy: string, input?: LinkInput) {
    return db.transaction(async (tx) => {
      await lockArtifact(tx, artifactId, "content");
      const now = clock.now();
      const [row] = await tx.select().from(shareLinks).where(primary(artifactId)).for("update");
      const live = row && isLiveLink(row, now) ? row : undefined;
      if (!input && !live) throw new ApiError("not_found", "There is no active link to reset.");
      const expiresAt =
        input?.expiresIn === undefined
          ? (live?.expiresAt ?? null)
          : input.expiresIn === null
            ? null
            : new Date(now.getTime() + EXPIRES[input.expiresIn]);
      const permission = input?.permission ?? live?.permission ?? "view";
      if (input && live) {
        const updated = { ...live, permission, expiresAt };
        await tx.update(shareLinks).set({ permission, expiresAt }).where(eq(shareLinks.id, live.id));
        return linkView(updated);
      }
      if (row) await tx.update(shareLinks).set({ revokedAt: now }).where(eq(shareLinks.id, row.id));
      const secret = randomSecret();
      const id = Bun.randomUUIDv7();
      const tokenEnc = JSON.stringify(
        encryptProviderKey(Buffer.from(secret), linkContext({ orgId, id }), 1, ring),
      );
      const [inserted] = await tx
        .insert(shareLinks)
        .values({
          id,
          orgId,
          artifactId,
          createdBy,
          createdAt: now,
          permission,
          expiresAt,
          primary: true,
          tokenHash: sha256(secret),
          tokenEnc,
        })
        .returning();
      if (!inserted) throw new Error("no primary share link row");
      return linkView(inserted);
    });
  }

  routes.put("/api/artifacts/:id/link", linkWrite, async (c) => {
    const { caller, resource, org } = c.var;
    requireCan(caller, "artifact.share_outside", resource);
    if (!org.settings.linkSharing) {
      throw new ApiError("forbidden", "Link sharing is turned off for this organization.");
    }
    const input = await parseBody(c, CreateShareLink);
    return c.json({ link: await savePrimary(resource.id, org.id, caller.person.id, input) });
  });

  routes.post("/api/artifacts/:id/link/reset", linkWrite, async (c) => {
    const { caller, resource, org } = c.var;
    requireCan(caller, "artifact.share_outside", resource);
    if (!org.settings.linkSharing) {
      throw new ApiError("forbidden", "Link sharing is turned off for this organization.");
    }
    return c.json({ link: await savePrimary(resource.id, org.id, caller.person.id) });
  });

  routes.delete("/api/artifacts/:id/link", linkWrite, async (c) => {
    const { id } = c.var.resource;
    await db.transaction(async (tx) => {
      await lockArtifact(tx, id, "content");
      await tx.update(shareLinks).set({ revokedAt: clock.now() }).where(primary(id));
    });
    return c.json({ ok: true });
  });

  routes.post(
    "/api/artifacts/:id/links",
    { action: "artifact.share", resource: artifact, writes: true },
    async (c) => {
      const resource = c.var.resource;
      requireCan(c.var.caller, "artifact.share_outside", resource);
      if (!c.var.org.settings.linkSharing) {
        throw new ApiError("forbidden", "Link sharing is turned off for this organization.");
      }
      const { permission, expiresIn } = await parseBody(c, CreateShareLink);
      const secret = randomSecret();
      const now = clock.now();
      const expiresAt = expiresIn ? new Date(now.getTime() + EXPIRES[expiresIn]) : null;
      const [link] = await db
        .insert(shareLinks)
        .values({
          id: Bun.randomUUIDv7(),
          orgId: c.var.org.id,
          artifactId: resource.id,
          tokenHash: sha256(secret),
          permission,
          createdBy: c.var.caller.person.id,
          createdAt: now,
          expiresAt,
        })
        .returning();
      if (!link) throw new Error("no share link row");
      return c.json({
        link: { id: link.id, permission, expiresAt: expiresAt?.toISOString() ?? null },
        url: `${env.publicUrl}/s/${secret}`,
      } satisfies ShareLinkCreated);
    },
  );

  routes.delete(
    "/api/artifacts/:id/links/:linkId",
    { action: "artifact.share", resource: artifact, writes: true },
    async (c) => {
      const resource = c.var.resource;
      const linkId = c.req.param("linkId");
      const revoked = isUuid(linkId)
        ? await db
            .update(shareLinks)
            .set({ revokedAt: clock.now() })
            .where(and(eq(shareLinks.id, linkId), eq(shareLinks.artifactId, resource.id)))
            .returning({ id: shareLinks.id })
        : [];
      if (revoked.length === 0) throw new ApiError("not_found", "Not found.");
      return c.json({ ok: true });
    },
  );

  async function liveLink(c: ApiContext) {
    const row = await findLiveLink(deps, c.var.org, c.req.param("token") as string);
    if (!row) throw new ApiError("gone", "This link no longer works.");
    return row;
  }

  const ogHash = async (artifactId: string, n: number) => {
    const [version] = await db
      .select({ files: versions.files })
      .from(versions)
      .where(and(eq(versions.artifactId, artifactId), eq(versions.n, n)))
      .limit(1);
    return version?.files[OG_IMAGE]?.hash ?? null;
  };

  routes.get("/api/s/:token", { public: true }, async (c) => {
    const { link, artifact: row, project, sharedBy } = await liveLink(c);
    const [first] = await db
      .select({ renders: frames.renders })
      .from(frames)
      .innerJoin(versions, eq(versions.id, frames.versionId))
      .where(and(eq(versions.artifactId, row.id), eq(versions.n, row.latestVersion)))
      .orderBy(asc(frames.y), asc(frames.x))
      .limit(1);
    const caller = c.var.caller;
    const held =
      caller.kind === "guest"
        ? caller.links
        : caller.kind === "person"
          ? caller.sharedGuest?.links
          : undefined;
    const named = held?.some((entry) => entry.shareLinkId === link.id && entry.active && entry.name) ?? false;
    return c.json({
      artifact: {
        id: row.id,
        project,
        slug: row.slug,
        title: row.title,
        cover: first ? { renderHash: first.renders.thumb } : { title: row.title },
      },
      permission: link.permission,
      needsName: !named,
      sharedBy,
    } satisfies ShareLinkPreview);
  });

  routes.get("/api/s/:token/cover", { public: true }, async (c) => {
    const { artifact: row } = await liveLink(c);
    const hash = await ogHash(row.id, row.latestVersion);
    // A publisher chose the type: opened by itself, it downloads. A link preview shows the picture all the same.
    const asFile = { responseContentDisposition: "attachment" };
    if (hash) return c.redirect(await deps.bucket.presignGet(blobKey(hash), asFile), 302);
    const [first] = await db
      .select({ renders: frames.renders })
      .from(frames)
      .innerJoin(versions, eq(versions.id, frames.versionId))
      .where(and(eq(versions.artifactId, row.id), eq(versions.n, row.latestVersion)))
      .orderBy(asc(frames.y), asc(frames.x))
      .limit(1);
    if (!first) throw new ApiError("not_found", "Not found.");
    return c.redirect(await deps.bucket.presignGet(blobKey(first.renders["2x"]), asFile), 302);
  });

  routes.post("/api/s/:token/guest", { public: true }, async (c) => {
    limits.hit(`guest:${deps.clientIp(c)}`, 20, HOUR_MS);
    const { link, artifact: row, project } = await liveLink(c);
    const { name } = await parseBody(c, GuestName.partial());
    const orgId = c.get("org").id;
    const now = clock.now();

    let secret = getCookie(c, GUEST_COOKIE);
    let [guest] = secret
      ? await db
          .select()
          .from(guests)
          .where(and(eq(guests.orgId, orgId), eq(guests.tokenHash, sha256(secret))))
          .limit(1)
      : [];
    if (!guest) {
      secret = randomSecret();
      [guest] = await db
        .insert(guests)
        .values({ id: Bun.randomUUIDv7(), orgId, tokenHash: sha256(secret), lastSeenAt: now, createdAt: now })
        .returning();
    }
    if (!guest || !secret) throw new Error("no guest row");
    // 90 days from first use, and never past the link's own expiry (02).
    const limit = now.getTime() + GUEST_DAYS * DAY_MS;
    const expiresAt = new Date(
      !link.primary && link.expiresAt ? Math.min(limit, link.expiresAt.getTime()) : limit,
    );
    const [redemption] = await db
      .insert(guestLinks)
      .values({ guestId: guest.id, orgId, shareLinkId: link.id, name: name ?? "", createdAt: now, expiresAt })
      .onConflictDoUpdate({
        target: [guestLinks.guestId, guestLinks.shareLinkId],
        set: {
          name: sql`coalesce(nullif(${guestLinks.name}, ''), excluded.name)`,
          expiresAt: sql`case when ${guestLinks.expiresAt} <= ${now.toISOString()}::timestamptz then ${expiresAt.toISOString()}::timestamptz else ${guestLinks.expiresAt} end`,
        },
      })
      .returning({ name: guestLinks.name });
    setSessionCookie(c, GUEST_COOKIE, secret, GUEST_DAYS, isSecureRequest(c, await deps.origins()));
    return c.json({
      guest: { id: guest.id, name: redemption?.name ?? "" },
      artifact: { id: row.id, project, slug: row.slug },
    });
  });
}
