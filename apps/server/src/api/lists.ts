import {
  type Artifact,
  type Home,
  parseSearchQuery,
  SEARCH_FILTER_KEYS,
  type SearchResults,
  Seen,
} from "@artifacts/schema";
import { and, desc, eq, ilike, inArray, isNull, sql } from "drizzle-orm";
import { heldProjects, type LoadedArtifact, toProject, toProjects } from "../auth/access.ts";
import { type Caller, guestCommentLink, viewerId } from "../auth/caller.ts";
import { can, canAfterReauth } from "../auth/can.ts";
import { containing } from "../db/index.ts";
import {
  artifacts,
  artifactTeamAccess,
  comments,
  decisions,
  guestViews,
  pages,
  people,
  projectAccess,
  projects,
  teams,
  threads,
  versions,
  views,
} from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { etagJson } from "../http/etag.ts";
import { artifactBySlug, artifactParam } from "../http/resources.ts";
import type { RouteRequest, Routes } from "../http/routes.ts";
import { buildCards, matchesType, openCounts, outlines } from "../library/cards.ts";
import { spaceFolders } from "../library/folders.ts";
import { beginSearch, searchHits, snippet } from "../library/search.ts";
import { filteredSearchIds, searchIds, searchOptions } from "../library/search-filters.ts";
import { ofType } from "../library/types.ts";
import { visibleTo } from "../library/visible.ts";
import { changedSince, hashesOf } from "../versions/diff.ts";
import { wikiAudiences } from "../wiki/service.ts";

const RESULTS = 20;
const RECENT = 20;
const FRONT_PAGE = 20;
const MAX_POSITION_CHARS = 2000;

const visible = (deps: Deps, c: RouteRequest, projectId?: string) =>
  visibleTo(deps, c.var.org.id, c.var.caller, { projectId });

const CONTENT_SOURCES = ["block", "frame", "summary", "tag", "note"] as const;
const matches = (text: string, q: string | undefined) => !q || text.toLowerCase().includes(q.toLowerCase());

export function listRoutes(routes: Routes, deps: Deps) {
  const { db, clock } = deps;
  const artifactById = artifactParam(deps);

  /** Projects a team has, or holds an artifact in. It only ever narrows what the caller already sees. */
  async function teamProjects(orgId: string, caller: Caller, slug: string) {
    if (!can(caller, "team.read", { type: "org" })) return new Set<string>();
    const [direct, through] = await Promise.all([
      db
        .select({ id: projectAccess.projectId })
        .from(projectAccess)
        .innerJoin(teams, eq(teams.id, projectAccess.teamId))
        .where(and(eq(teams.orgId, orgId), eq(teams.slug, slug))),
      db
        .select({ id: artifacts.projectId })
        .from(artifactTeamAccess)
        .innerJoin(teams, eq(teams.id, artifactTeamAccess.teamId))
        .innerJoin(artifacts, eq(artifacts.id, artifactTeamAccess.artifactId))
        .where(and(eq(teams.orgId, orgId), eq(teams.slug, slug))),
    ]);
    return new Set([...direct, ...through].map((row) => row.id));
  }

  routes.get("/api/search/options", { action: "home.read", compress: true }, async (c) => {
    const options = await searchOptions(deps, c.var.caller, await visibleSearchIds(c));
    return etagJson(c, options);
  });

  async function visibleSearchIds(c: RouteRequest) {
    // SPEC 5.5: archived artifacts leave people's search. Agents ask for them through the library.
    return (await visible(deps, c)).filter(({ row }) => !row.archivedAt).map(({ row }) => row.id);
  }

  routes.get("/api/search", { action: "home.read", compress: true }, async (c) => {
    const parsed = parseSearchQuery((c.req.query("q") ?? "").slice(0, 2048));
    const q = parsed.text.toLowerCase().slice(0, 100);
    const filters = { ...parsed.filters };
    for (const key of SEARCH_FILTER_KEYS) {
      const value = c.req.query(key)?.trim().slice(0, 200);
      if (value && !filters[key]) filters[key] = value;
    }
    const empty: SearchResults = { artifacts: [], pages: [], comments: [], content: [] };
    if (q.length < 2 && !Object.keys(filters).length) return c.json(empty);
    const release = await beginSearch(deps, c.var.caller);
    try {
      const list = (await visible(deps, c)).filter(({ row }) => !row.archivedAt);
      const known = new Map(list.map((entry) => [entry.row.id, entry]));
      const ids = await filteredSearchIds(deps, c.var.caller, [...known.keys()], filters);
      if (ids.length === 0) return c.json(empty);
      const result = (id: string) => {
        const { row, project } = known.get(id) as LoadedArtifact;
        return { id, project: project.slug, projectName: project.name, slug: row.slug, title: row.title };
      };
      const idsSql = searchIds(ids);
      const like = containing(q);
      const titleRows = db
        .select({ id: artifacts.id })
        .from(artifacts)
        .where(
          and(
            sql`${artifacts.id} = any(${idsSql})`,
            q.length >= 2
              ? sql`(${artifacts.title} ilike ${like} or ${artifacts.slug} ilike ${like})`
              : undefined,
          ),
        )
        .orderBy(desc(artifacts.updatedAt), artifacts.id)
        .limit(RESULTS);
      if (q.length < 2) {
        return c.json({ ...empty, artifacts: (await titleRows).map(({ id }) => result(id)) });
      }
      const [titles, pageRows, commentRows, content] = await Promise.all([
        titleRows,
        db
          .select({ artifactId: versions.artifactId, key: pages.pageKey, title: pages.title })
          .from(pages)
          .innerJoin(versions, eq(versions.id, pages.versionId))
          .innerJoin(artifacts, eq(artifacts.id, versions.artifactId))
          .where(
            and(
              sql`${versions.artifactId} = any(${idsSql})`,
              eq(versions.n, artifacts.latestVersion),
              ilike(pages.title, like),
            ),
          )
          .limit(RESULTS),
        db
          .select({
            thread: threads.n,
            pageKey: threads.pageKey,
            artifactId: threads.artifactId,
            body: comments.body,
            author: comments.authorName,
          })
          .from(comments)
          .innerJoin(threads, eq(threads.id, comments.threadId))
          .where(and(sql`${threads.artifactId} = any(${idsSql})`, ilike(comments.body, like)))
          .orderBy(desc(comments.createdAt))
          .limit(RESULTS),
        // Words in the work itself, which the title and comment searches above can't see.
        searchHits(deps, { ids, q, limit: RESULTS, offset: 0, sources: CONTENT_SOURCES }),
      ]);
      return c.json({
        artifacts: titles.map(({ id }) => result(id)),
        pages: pageRows.map((row) => ({
          ...result(row.artifactId),
          pageKey: row.key,
          pageTitle: row.title,
        })),
        comments: commentRows.map((row) => ({
          ...result(row.artifactId),
          thread: row.thread,
          pageKey: row.pageKey,
          body: row.body.slice(0, 200),
          author: row.author,
        })),
        content: content.map((hit) => ({
          ...result(hit.artifactId),
          source: hit.source,
          pageKey: hit.page,
          ref: hit.ref,
          snippet: snippet(hit.text, q),
        })),
      } satisfies SearchResults);
    } finally {
      release();
    }
  });

  routes.get("/api/home", { action: "home.read", compress: true }, async (c) => {
    const type = c.req.query("type");
    const list = ofType(await visible(deps, c), type);
    const caller = c.get("caller");
    const open = (await outlines(deps, caller, list)).filter(({ artifact }) => !artifact.row.archivedAt);
    const who = viewerId(caller);
    const seen = who.person
      ? await db
          .select({ artifactId: views.artifactId })
          .from(views)
          .where(
            and(
              eq(views.personId, who.person),
              type === undefined
                ? undefined
                : inArray(
                    views.artifactId,
                    open.map(({ artifact }) => artifact.id),
                  ),
            ),
          )
          .orderBy(desc(views.lastSeenAt))
          .limit(RECENT)
      : [];
    const drafts = open.flatMap(({ artifact: { row }, publishedAt }) =>
      publishedAt === null && row.publisherId === who.person ? [row.id] : [],
    );
    const ownDrafts = new Set(drafts);
    const newest = open
      .filter(({ artifact, publishedAt }) => publishedAt !== null || ownDrafts.has(artifact.id))
      .map(({ artifact, publishedAt }) => ({ id: artifact.id, at: publishedAt ?? artifact.row.createdAt }))
      .sort((a, b) => b.at.getTime() - a.at.getTime() || a.id.localeCompare(b.id))
      .slice(0, FRONT_PAGE);
    // A card costs far more than its outline, so only these get one.
    const shown = new Set([...drafts, ...seen.map((row) => row.artifactId), ...newest.map((row) => row.id)]);
    const cards = await buildCards(
      deps,
      caller,
      open.flatMap(({ artifact, waiting }) => (waiting || shown.has(artifact.id) ? [artifact] : [])),
    );
    const byId = new Map(cards.map((card) => [card.id, card]));
    const body: Home = {
      waiting: cards.filter((card) => card.status.kind === "waiting"),
      recent: [...new Set([...drafts, ...seen.map(({ artifactId }) => artifactId)])].flatMap((id) => {
        const card = byId.get(id);
        return card ? [card] : [];
      }),
      frontPage: newest.flatMap(({ id }) => {
        const card = byId.get(id);
        return card ? [card] : [];
      }),
    };
    return etagJson(c, body);
  });

  routes.get("/api/projects", { action: "project.list", compress: true }, async (c) => {
    const caller = c.get("caller");
    const list = ofType(await visible(deps, c), c.req.query("type"));
    const orgId = c.get("org").id;
    const held = c.req.query("type") === undefined ? await heldProjects(deps, orgId, caller) : [];
    const projectIds = [...new Set(list.map(({ row }) => row.projectId))];
    const seen = projectIds.length
      ? await db.select().from(projects).where(inArray(projects.id, projectIds))
      : [];
    // A grant shows a project before anything in it is visible, or a new grantee couldn't reach it.
    const merged = [...seen, ...held.filter((row) => !projectIds.includes(row.id))];
    const team = c.req.query("team");
    const onTeam = team ? await teamProjects(orgId, caller, team) : null;
    const q = c.req.query("q");
    const rows = merged.filter(
      (row) => (!onTeam || onTeam.has(row.id)) && (matches(row.name, q) || matches(row.slug, q)),
    );
    const type = c.req.query("type");
    const sort = c.req.query("sort") === "name" ? "name" : "recent";
    const places = await toProjects(deps, orgId, rows);
    const [open, audiences] = await Promise.all([
      // As cards count them: what's archived, or not published yet, has none.
      openCounts(
        deps,
        list.filter(({ row }) => !row.archivedAt && row.latestVersion > 0),
      ),
      wikiAudiences(
        deps,
        caller,
        places.filter((place) => place.row.kind === "wiki"),
      ),
    ]);
    const inProject = Map.groupBy(list, ({ row }) => row.projectId);
    const body = places
      .flatMap((place) => {
        const { row } = place;
        const own = inProject.get(row.id) ?? [];
        const live = own.filter((entry) => !entry.row.archivedAt && matchesType(entry.row, type));
        if (type && !live.length) return [];
        const updated = own.reduce(
          (latest, entry) => Math.max(latest, entry.row.updatedAt.getTime()),
          own.length === 0 ? row.updatedAt.getTime() : 0,
        );
        return [
          {
            id: row.id,
            canPublish: can(caller, "project.publish", place),
            slug: row.slug,
            name: row.name,
            repo: row.repo,
            ...audiences.get(row.id),
            artifactCount: live.length,
            openCount: live.reduce((sum, entry) => sum + (open.get(entry.row.id) ?? 0), 0),
            updatedAt: new Date(updated).toISOString(),
            restricted: row.restricted,
            kind: row.kind,
          },
        ];
      })
      .sort((a, b) =>
        sort === "name" ? a.name.localeCompare(b.name) : b.updatedAt.localeCompare(a.updatedAt),
      );
    return etagJson(c, body);
  });

  routes.get("/api/projects/:slug/artifacts", { action: "project.read", compress: true }, async (c) => {
    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.orgId, c.get("org").id), eq(projects.slug, c.req.param("slug") as string)))
      .limit(1);
    const list = project ? await visible(deps, c, project.id) : [];
    const place = project ? await toProject(deps, project) : null;
    const caller = c.get("caller");
    const holder = "person" in caller && place?.grants.some((row) => row.personId === caller.person.id);
    if (!project || !place || (list.length === 0 && !holder && !can(caller, "project.update", place)))
      throw new ApiError("not_found", "Not found.");
    const status = c.req.query("status") ?? "all";
    const q = c.req.query("q");
    const cards = (await buildCards(deps, c.get("caller"), ofType(list, c.req.query("type"))))
      .filter((card) => matches(card.title, q))
      .filter((card) => {
        if (status === "archived") return card.archivedAt !== null;
        if (card.archivedAt) return false;
        if (status === "your_turn") return card.status.kind === "waiting";
        if (status === "approved") return card.status.kind === "approved";
        if (status.startsWith("property:")) return card.properties?.status === status.slice(9);
        return true;
      })
      .sort((a, b) =>
        c.req.query("sort") === "name"
          ? a.title.localeCompare(b.title)
          : b.publishedAt.localeCompare(a.publishedAt),
      );
    const manageFolders = can(caller, "project.update", place);
    const folders = await spaceFolders(db, place.id);
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    const visibleFolders = new Set<string>();
    for (const { row } of list) {
      let id = row.folderId;
      while (id && !visibleFolders.has(id)) {
        visibleFolders.add(id);
        id = byId.get(id)?.parentId ?? null;
      }
    }
    return etagJson(c, {
      folders: manageFolders ? folders : folders.filter((folder) => visibleFolders.has(folder.id)),
      manageFolders,
      statuses: [
        ...new Set(list.flatMap(({ row }) => (row.properties.status ? [row.properties.status] : []))),
      ].sort(),
      project: {
        slug: project.slug,
        name: project.name,
        repo: project.repo,
        restricted: project.restricted,
        kind: project.kind,
        canShare: can(caller, "project.access.read", place),
      },
      artifacts: cards,
    });
  });

  async function detail(caller: Caller, resource: LoadedArtifact): Promise<Artifact> {
    const { row, project } = resource;
    const [card] = await buildCards(deps, caller, [resource]);
    if (!card) throw new ApiError("not_found", "Not found.");

    const versionList = await db
      .select({ id: versions.id, n: versions.n })
      .from(versions)
      .where(and(eq(versions.artifactId, row.id), isNull(versions.deletedAt)))
      .orderBy(desc(versions.n))
      .limit(2);
    const [latest, previous] = versionList;
    const pageRows = latest
      ? await db.select().from(pages).where(eq(pages.versionId, latest.id)).orderBy(pages.position)
      : [];
    const openThreads = await db
      .select({ pageKey: threads.pageKey })
      .from(threads)
      .where(and(eq(threads.artifactId, row.id), eq(threads.status, "open")));
    // A page has changed if anything on it is new or different since the version before.
    const changed = new Set<string>();
    if (latest && previous) {
      const [before, after] = await Promise.all([hashesOf(db, previous.id), hashesOf(db, latest.id)]);
      for (const kind of ["frames", "blocks"] as const) {
        for (const [key, hash] of after[kind]) {
          if (changedSince(before[kind], key, hash)) changed.add(key.slice(0, key.indexOf("/")));
        }
      }
    }
    const [decision] = await db
      .select({ row: decisions, by: people.name })
      .from(decisions)
      .innerJoin(people, eq(people.id, decisions.personId))
      .where(eq(decisions.artifactId, row.id))
      .orderBy(desc(decisions.createdAt))
      .limit(1);

    const [owner] = row.properties.ownerId
      ? await db
          .select({ name: people.name })
          .from(people)
          .where(
            and(eq(people.orgId, row.orgId), eq(people.id, row.properties.ownerId), isNull(people.removedAt)),
          )
      : [];
    const body: Artifact = {
      ...card,
      ownerName: owner?.name ?? null,
      projectKind: project.kind,
      visibility: row.visibility,
      publisherId: row.publisherId,
      hasBackend: row.hasBackend,
      pages: pageRows.map((page) => ({
        key: page.pageKey,
        kind: page.kind,
        title: page.title,
        group: page.group,
        changed: changed.has(page.pageKey),
        open: openThreads.filter((thread) => thread.pageKey === page.pageKey).length,
      })),
      decision: decision
        ? {
            kind: decision.row.kind,
            note: decision.row.note,
            version: decision.row.version,
            by: decision.by,
            at: decision.row.createdAt.toISOString(),
          }
        : null,
      permissions: {
        publish: can(caller, "artifact.publish", resource),
        comment: can(caller, "artifact.comment", resource),
        guest: caller.kind === "guest" || undefined,
        guestNeedsName: caller.kind === "guest" && guestCommentLink(caller.links, resource.id)?.name === "",
        decide: can(caller, "artifact.decide", resource),
        manage: can(caller, "artifact.manage", resource),
        share: can(caller, "artifact.share", resource),
        delete: can(caller, "artifact.delete", resource),
        purge: canAfterReauth(caller, "artifact.purge", resource),
      },
    };
    return body;
  }

  routes.get(
    "/api/artifacts/by-slug/:project/:slug",
    { action: "artifact.read", resource: artifactBySlug(deps), page: true, compress: true },
    async (c) => {
      const { project, row } = c.var.resource;
      if (project.slug !== c.req.param("project") || row.slug !== c.req.param("slug")) {
        return c.redirect(
          `/api/artifacts/by-slug/${encodeURIComponent(project.slug)}/${encodeURIComponent(row.slug)}`,
          307,
        );
      }
      return etagJson(c, await detail(c.var.caller, c.var.resource));
    },
  );

  routes.get(
    "/api/artifacts/:id",
    { action: "artifact.read", resource: artifactById, page: true, compress: true },
    async (c) => etagJson(c, await detail(c.var.caller, c.var.resource)),
  );

  routes.post("/api/artifacts/:id/seen", { action: "artifact.read", resource: artifactById }, async (c) => {
    const body = await parseBody(c, Seen);
    const { resource } = c.var;
    const artifactId = resource.id;
    const orgId = c.var.org.id;
    const who = viewerId(c.var.caller);
    const now = clock.now();
    // Nobody has seen a version that doesn't exist yet, so it can't be marked seen in advance.
    const version = Math.min(body.version, resource.row.latestVersion);
    // A position is kept only for a page the artifact has, and small, so the row can't be filled with junk.
    const [page] = body.pageKey
      ? await db
          .select({ key: pages.pageKey })
          .from(pages)
          .innerJoin(versions, eq(versions.id, pages.versionId))
          .where(and(eq(versions.artifactId, artifactId), eq(pages.pageKey, body.pageKey)))
          .limit(1)
      : [];
    const position =
      page && JSON.stringify(body.position ?? null).length <= MAX_POSITION_CHARS
        ? { [page.key]: body.position ?? null }
        : {};
    const merge = (column: unknown) => sql`${column} || ${JSON.stringify(position)}::jsonb`;
    if (who.person) {
      await db
        .insert(views)
        .values({
          personId: who.person,
          orgId,
          artifactId,
          lastSeenVersion: version,
          lastSeenAt: now,
          positions: position,
        })
        .onConflictDoUpdate({
          target: [views.personId, views.artifactId],
          set: {
            lastSeenVersion: sql`greatest(${views.lastSeenVersion}, ${version})`,
            lastSeenAt: now,
            positions: merge(views.positions),
          },
        });
    } else if (who.guest) {
      await db
        .insert(guestViews)
        .values({
          guestId: who.guest,
          orgId,
          artifactId,
          lastSeenVersion: version,
          lastSeenAt: now,
          positions: position,
        })
        .onConflictDoUpdate({
          target: [guestViews.guestId, guestViews.artifactId],
          set: {
            lastSeenVersion: sql`greatest(${guestViews.lastSeenVersion}, ${version})`,
            lastSeenAt: now,
            positions: merge(guestViews.positions),
          },
        });
    }
    return c.json({ ok: true });
  });
}
