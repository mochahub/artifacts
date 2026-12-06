import {
  type ArtifactCard,
  agentLabel,
  type LibraryCard,
  type LibraryMatch,
  type PageMeta,
  SUMMARY_MAX,
} from "@artifacts/schema";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import type { LoadedArtifact } from "../auth/access.ts";
import { type Caller, viewerId } from "../auth/caller.ts";
import {
  artifacts,
  blocks,
  boardVersions,
  comments,
  decisions,
  frames,
  guestViews,
  pages,
  people,
  threads,
  versions,
  views,
} from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { changes, frameHashes } from "../versions/diff.ts";
import { visibleTo } from "./visible.ts";

export const matchesType = (row: { type: string | null }, type?: string) =>
  !type || row.type === (type === "untyped" ? null : type);

const clip = (text: string, max = SUMMARY_MAX) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(0, max - 1))}…`;
};

/** Versions from before `summary` stay valid: they show their first text instead (05). */
async function fallbackSummaries(deps: Deps, rows: { id: string; message: string | null }[]) {
  const ids = rows.map((row) => row.id);
  const result = new Map<string, string>();
  if (ids.length === 0) return result;
  const [blockRows, frameRows] = await Promise.all([
    deps.db
      .selectDistinctOn([blocks.versionId], { versionId: blocks.versionId, text: blocks.text })
      .from(blocks)
      .where(inArray(blocks.versionId, ids))
      .orderBy(blocks.versionId, blocks.id),
    deps.db
      .select({ versionId: frames.versionId, title: frames.title })
      .from(frames)
      .where(inArray(frames.versionId, ids))
      .orderBy(frames.y, frames.x)
      .limit(ids.length * 12),
  ]);
  for (const row of rows) {
    const first = blockRows.find((entry) => entry.versionId === row.id)?.text;
    const titles = frameRows
      .filter((entry) => entry.versionId === row.id && entry.title)
      .map((entry) => entry.title)
      .join(", ");
    result.set(row.id, clip(first || row.message || titles));
  }
  return result;
}

/** Like the wiki view, derive trust only from sources this caller can read, including off-page ones. */
async function wikiMetadata(deps: Deps, caller: Caller, list: LoadedArtifact[]) {
  const projectIds = [...new Set(list.filter((a) => a.project.kind === "wiki").map((a) => a.project.id))];
  const result = new Map<string, Pick<LibraryCard, "role" | "untrusted" | "origin">>();
  const first = list[0];
  if (!first || !projectIds.length) return result;
  const visible = await visibleTo(deps, first.row.orgId, caller, { projectIds });
  if (!visible.length) return result;
  const latest = await deps.db
    .select({ id: artifacts.id, projectId: artifacts.projectId, slug: artifacts.slug, wiki: versions.wiki })
    .from(artifacts)
    .innerJoin(versions, and(eq(versions.artifactId, artifacts.id), eq(versions.n, artifacts.latestVersion)))
    .where(
      inArray(
        artifacts.id,
        visible.map((a) => a.id),
      ),
    );
  const wanted = new Set(list.map((a) => a.id));
  for (const a of latest) {
    if (!wanted.has(a.id)) continue;
    result.set(a.id, {
      role: a.wiki?.role ?? "page",
      origin: a.wiki?.origin ? clip(a.wiki.origin, 200) : null,
      untrusted:
        a.wiki?.role === "source"
          ? a.wiki.untrusted === true
          : latest.some(
              (s) =>
                s.projectId === a.projectId &&
                s.wiki?.role === "source" &&
                a.wiki?.sources.includes(s.slug) &&
                s.wiki.untrusted === true,
            ),
    });
  }
  return result;
}

/** Compact cards, in the order given: everything an agent needs to decide whether to open one. */
export async function libraryCards(
  deps: Deps,
  caller: Caller,
  list: LoadedArtifact[],
  matches: Map<string, z.infer<typeof LibraryMatch>> = new Map(),
): Promise<LibraryCard[]> {
  if (list.length === 0) return [];
  const ids = list.map(({ row }) => row.id);
  const [cards, versionRows, decisionRows, wiki] = await Promise.all([
    buildCards(deps, caller, list),
    deps.db
      .select({
        id: versions.id,
        artifactId: versions.artifactId,
        n: versions.n,
        summary: versions.summary,
        tags: versions.tags,
        message: versions.message,
      })
      .from(versions)
      .where(inArray(versions.artifactId, ids)),
    deps.db
      .select()
      .from(decisions)
      .where(inArray(decisions.artifactId, ids))
      .orderBy(desc(decisions.createdAt)),
    wikiMetadata(deps, caller, list),
  ]);
  const head = new Map(
    list.flatMap(({ row }) => {
      const version = versionRows.find((v) => v.artifactId === row.id && v.n === row.latestVersion);
      return version ? [[row.id, version] as const] : [];
    }),
  );
  const fallback = await fallbackSummaries(
    deps,
    [...head.values()].filter((version) => !version.summary),
  );
  const byId = new Map(cards.map((card) => [card.id, card]));
  return list.flatMap(({ row, project }) => {
    const card = byId.get(row.id);
    const version = head.get(row.id);
    if (!card) return [];
    const decision = decisionRows.find((entry) => entry.artifactId === row.id);
    const result: LibraryCard = {
      project: project.slug,
      slug: row.slug,
      title: row.title,
      type: row.type,
      properties: row.properties,
      folderId: row.folderId,
      summary: version ? (version.summary ?? fallback.get(version.id) ?? "") : "",
      tags: version?.tags ?? [],
      status: card.status.kind,
      outcome: {
        decision: decision?.kind ?? null,
        decisionVersion: decision?.version ?? null,
        openComments: card.counts.open,
        archived: row.archivedAt !== null,
      },
      latestVersion: row.latestVersion,
      updatedAt: row.updatedAt.toISOString(),
      match: matches.get(row.id) ?? null,
      ...wiki.get(row.id),
    };
    // Wiki metadata shares the card's JSON budget, including escaped characters.
    const fit = (text: string) => {
      const excess = JSON.stringify(result).length - 1800;
      return excess > 0 ? clip(text, Math.max(1, text.length - excess)) : text;
    };
    result.summary = fit(result.summary);
    if (result.match) result.match = { ...result.match, snippet: fit(result.match.snippet) };
    return [result];
  });
}

/** Status, counts and cover for a set of artifacts, in as few queries as possible (02, "Derived state"). */
export async function buildCards(
  deps: Deps,
  caller: Caller,
  list: LoadedArtifact[],
): Promise<ArtifactCard[]> {
  if (list.length === 0) return [];
  const { db } = deps;
  const ids = list.map(({ row }) => row.id);
  const who = viewerId(caller);
  const draftIds = [
    ...new Set(list.filter(({ row }) => row.latestVersion === 0).map(({ row }) => row.publisherId)),
  ];

  const [versionRows, decisionRows, threadRows, viewRows, draftPublishers] = await Promise.all([
    db
      .select({
        id: versions.id,
        artifactId: versions.artifactId,
        n: versions.n,
        agent: versions.agent,
        publishedAt: versions.publishedAt,
        publisher: people.name,
        summary: versions.summary,
      })
      .from(versions)
      .innerJoin(people, eq(people.id, versions.publishedBy))
      .where(and(inArray(versions.artifactId, ids), isNull(versions.deletedAt)))
      .orderBy(desc(versions.n)),
    db.select().from(decisions).where(inArray(decisions.artifactId, ids)).orderBy(desc(decisions.createdAt)),
    db
      .select({
        id: threads.id,
        artifactId: threads.artifactId,
        status: threads.status,
        person: threads.authorPersonId,
        guest: threads.authorGuestId,
      })
      .from(threads)
      .where(inArray(threads.artifactId, ids)),
    who.person
      ? db
          .select({
            artifactId: views.artifactId,
            lastSeenVersion: views.lastSeenVersion,
            lastSeenAt: views.lastSeenAt,
          })
          .from(views)
          .where(and(eq(views.personId, who.person), inArray(views.artifactId, ids)))
      : who.guest
        ? db
            .select({
              artifactId: guestViews.artifactId,
              lastSeenVersion: guestViews.lastSeenVersion,
              lastSeenAt: guestViews.lastSeenAt,
            })
            .from(guestViews)
            .where(and(eq(guestViews.guestId, who.guest), inArray(guestViews.artifactId, ids)))
        : Promise.resolve([]),
    draftIds.length
      ? db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, draftIds))
      : [],
  ]);

  const latestByArtifact = new Map<string, (typeof versionRows)[number][]>();
  for (const version of versionRows) {
    latestByArtifact.set(version.artifactId, [...(latestByArtifact.get(version.artifactId) ?? []), version]);
  }
  const heads = [...latestByArtifact.values()].flatMap((recent) => recent.slice(0, 2).map(({ id }) => id));
  const latestIds = [...latestByArtifact.values()].flatMap(([latest]) => (latest ? [latest.id] : []));
  const [frameRows, pageRows, boardCovers] = heads.length
    ? await Promise.all([
        db
          .select({
            versionId: frames.versionId,
            pageKey: frames.pageKey,
            frameKey: frames.frameKey,
            contentHash: frames.contentHash,
            renders: frames.renders,
            y: frames.y,
            x: frames.x,
            w: frames.w,
            h: frames.h,
          })
          .from(frames)
          .where(inArray(frames.versionId, heads)),
        db
          .select({
            versionId: pages.versionId,
            key: pages.pageKey,
            cover: sql<PageMeta["cover"]>`${pages.meta}->'cover'`,
            items: sql<PageMeta["items"]>`${pages.meta}->'items'`,
          })
          .from(pages)
          .where(inArray(pages.versionId, latestIds))
          .orderBy(pages.position, pages.pageKey),
        // An unpublished draft's capture must never appear on a card.
        db
          .select({ versionId: boardVersions.versionId, renders: boardVersions.renders })
          .from(boardVersions)
          .where(inArray(boardVersions.versionId, latestIds)),
      ])
    : [[], [], []];

  const replies = new Map<string, number>();
  const mine = threadRows.filter(
    (t) => (who.person && t.person === who.person) || (who.guest && t.guest === who.guest),
  );
  if (mine.length > 0) {
    const replyRows = await db
      .select({
        threadId: comments.threadId,
        createdAt: comments.createdAt,
        person: comments.authorPersonId,
        agent: comments.agent,
        guest: comments.authorGuestId,
      })
      .from(comments)
      .where(
        inArray(
          comments.threadId,
          mine.map((t) => t.id),
        ),
      );
    for (const thread of mine) {
      const seenAt = viewRows.find((row) => row.artifactId === thread.artifactId)?.lastSeenAt ?? new Date(0);
      const count = replyRows.filter(
        (reply) =>
          reply.threadId === thread.id &&
          reply.createdAt > seenAt &&
          (reply.agent !== null || (who.person ? reply.person !== who.person : reply.guest !== who.guest)),
      ).length;
      replies.set(thread.artifactId, (replies.get(thread.artifactId) ?? 0) + count);
    }
  }

  const pagesByVersion = new Map<string, typeof pageRows>();
  for (const page of pageRows) {
    const own = pagesByVersion.get(page.versionId) ?? [];
    own.push(page);
    pagesByVersion.set(page.versionId, own);
  }

  return list.flatMap(({ row, project }) => {
    const [latest, previous] = latestByArtifact.get(row.id) ?? [];
    if (!latest) {
      if (row.latestVersion !== 0) return [];
      return [
        {
          id: row.id,
          project: project.slug,
          slug: row.slug,
          title: row.title,
          cover: { title: row.title },
          pageCount: 0,
          latestVersion: 0,
          status: { kind: "not_reviewed" },
          counts: { open: 0, changedFrames: 0, repliesToYou: 0 },
          publishedBy: draftPublishers.find(({ id }) => id === row.publisherId)?.name ?? "",
          agent: null,
          publishedAt: row.createdAt.toISOString(),
          archivedAt: row.archivedAt?.toISOString() ?? null,
          type: row.type,
          properties: row.properties,
          folderId: row.folderId,
        },
      ];
    }
    const decision = decisionRows.find((entry) => entry.artifactId === row.id);
    const view = viewRows.find((entry) => entry.artifactId === row.id);
    const unseen = latest.n > (view?.lastSeenVersion ?? 0) || (replies.get(row.id) ?? 0) > 0;

    let status: ArtifactCard["status"];
    if (decision?.kind === "approved" && decision.version === latest.n) {
      status = { kind: "approved", version: latest.n };
    } else if (decision?.kind === "changes_requested" && decision.createdAt > latest.publishedAt) {
      status = {
        kind: "with_agent",
        agent: latest.agent ? agentLabel(latest.publisher, latest.agent) : latest.publisher,
      };
    } else if (unseen) status = { kind: "waiting" };
    else status = { kind: "not_reviewed" };

    const framesOf = (versionId: string) => frameRows.filter((frame) => frame.versionId === versionId);
    const own = framesOf(latest.id);
    const changedFrames = previous
      ? changes(frameHashes(framesOf(previous.id)), frameHashes(own)).changed.length
      : 0;
    const ownPages = pagesByVersion.get(latest.id) ?? [];
    const sortedFrames = [...own].sort((a, b) => a.y - b.y || a.x - b.x);
    const image = ({ hash, width, height }: { hash: string; width?: number; height?: number }) => ({
      renderHash: hash,
      w: width,
      h: height,
    });
    const frameImage = (frame: (typeof own)[number]) =>
      image({ hash: frame.renders.thumb, width: frame.w, height: frame.h });
    const thumbnail = boardCovers.find((board) => board.versionId === latest.id)?.renders?.thumbnail;
    let cover: ArtifactCard["cover"] | undefined = thumbnail ? image(thumbnail) : undefined;
    for (const page of ownPages) {
      if (cover) break;
      const frame = sortedFrames.find((entry) => entry.pageKey === page.key);
      const galleryImage = page.items?.find((item) => item.type?.startsWith("image/"));
      if (page.cover) cover = image(page.cover);
      else if (frame) cover = frameImage(frame);
      else if (galleryImage) cover = image(galleryImage);
    }
    if (!cover && sortedFrames[0]) cover = frameImage(sortedFrames[0]);
    return [
      {
        id: row.id,
        project: project.slug,
        slug: row.slug,
        title: row.title,
        type: row.type,
        properties: row.properties,
        folderId: row.folderId,
        cover: cover ?? { title: row.title, ...(latest.summary ? { summary: latest.summary } : {}) },
        ...(cover && latest.summary ? { summary: latest.summary } : {}),
        pageCount: ownPages.length,
        latestVersion: latest.n,
        status,
        counts: {
          open: threadRows.filter((t) => t.artifactId === row.id && t.status === "open").length,
          repliesToYou: replies.get(row.id) ?? 0,
          changedFrames,
        },
        publishedBy: latest.publisher,
        agent: latest.agent ? agentLabel(latest.publisher, latest.agent) : null,
        publishedAt: latest.publishedAt.toISOString(),
        archivedAt: row.archivedAt?.toISOString() ?? null,
      },
    ];
  });
}
