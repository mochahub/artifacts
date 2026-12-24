import {
  type ArtifactCard,
  agentLabel,
  type LibraryCard,
  type LibraryMatch,
  type PageMeta,
  SUMMARY_MAX,
} from "@artifacts/schema";
import { and, count, desc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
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

type Ids = { row: { id: string } }[];
const idsOf = (list: Ids) => list.map(({ row }) => row.id);

/** What a card's status is worked out from, for a set of artifacts: one row for each, or none. */
export async function reviewsOf({ db }: Pick<Deps, "db">, caller: Caller, list: Ids) {
  const ids = idsOf(list);
  const who = viewerId(caller);
  const reader = who.person
    ? {
        id: who.person,
        views,
        viewer: views.personId,
        asked: threads.authorPersonId,
        by: comments.authorPersonId,
      }
    : who.guest
      ? {
          id: who.guest,
          views: guestViews,
          viewer: guestViews.guestId,
          asked: threads.authorGuestId,
          by: comments.authorGuestId,
        }
      : null;
  const [decisionRows, viewRows, replyRows] = await Promise.all([
    db
      .selectDistinctOn([decisions.artifactId], {
        artifactId: decisions.artifactId,
        kind: decisions.kind,
        version: decisions.version,
        createdAt: decisions.createdAt,
      })
      .from(decisions)
      .where(inArray(decisions.artifactId, ids))
      .orderBy(decisions.artifactId, desc(decisions.createdAt)),
    reader
      ? db
          .select({ artifactId: reader.views.artifactId, version: reader.views.lastSeenVersion })
          .from(reader.views)
          .where(and(eq(reader.viewer, reader.id), inArray(reader.views.artifactId, ids)))
      : [],
    // Answers to the reader's own threads since they last looked, from anyone else or an agent.
    reader
      ? db
          .select({ artifactId: threads.artifactId, n: count() })
          .from(comments)
          .innerJoin(threads, eq(threads.id, comments.threadId))
          .leftJoin(
            reader.views,
            and(eq(reader.viewer, reader.id), eq(reader.views.artifactId, threads.artifactId)),
          )
          .where(
            and(
              eq(reader.asked, reader.id),
              inArray(threads.artifactId, ids),
              or(isNull(reader.views.lastSeenAt), gt(comments.createdAt, reader.views.lastSeenAt)),
              or(isNotNull(comments.agent), sql`${reader.by} is distinct from ${reader.id}`),
            ),
          )
          .groupBy(threads.artifactId)
      : [],
  ]);
  return {
    decisions: new Map(decisionRows.map((row) => [row.artifactId, row])),
    seen: new Map(viewRows.map((row) => [row.artifactId, row.version])),
    replies: new Map(replyRows.map((row) => [row.artifactId, row.n])),
  };
}
type Reviews = Awaited<ReturnType<typeof reviewsOf>>;

/** The latest live version of each artifact, before its card is built. */
type Head = { artifactId: string; n: number; publishedAt: Date };

function statusKind({ artifactId, n, publishedAt }: Head, reviews: Reviews): ArtifactCard["status"]["kind"] {
  const decision = reviews.decisions.get(artifactId);
  if (decision?.kind === "approved" && decision.version === n) return "approved";
  if (decision?.kind === "changes_requested" && decision.createdAt > publishedAt) return "with_agent";
  const unseen = n > (reviews.seen.get(artifactId) ?? 0) || (reviews.replies.get(artifactId) ?? 0) > 0;
  return unseen ? "waiting" : "not_reviewed";
}

/** `publishedAt` is null while the artifact is still being made. */
type Outline = { artifact: LoadedArtifact; waiting: boolean; publishedAt: Date | null };

/**
 * Whether each artifact waits for the caller, and when it was published. Home asks this of everything, to
 * build cards for only what it shows.
 */
export async function outlines(deps: Deps, caller: Caller, list: LoadedArtifact[]): Promise<Outline[]> {
  if (list.length === 0) return [];
  const [headRows, reviews] = await Promise.all([
    deps.db
      .selectDistinctOn([versions.artifactId], {
        artifactId: versions.artifactId,
        n: versions.n,
        publishedAt: versions.publishedAt,
      })
      .from(versions)
      .where(and(inArray(versions.artifactId, idsOf(list)), isNull(versions.deletedAt)))
      .orderBy(versions.artifactId, desc(versions.n)),
    reviewsOf(deps, caller, list),
  ]);
  const heads = new Map(headRows.map((head) => [head.artifactId, head]));
  return list.flatMap((artifact): Outline[] => {
    const head = heads.get(artifact.row.id);
    if (!head)
      return artifact.row.latestVersion === 0 ? [{ artifact, waiting: false, publishedAt: null }] : [];
    const waiting = statusKind(head, reviews) === "waiting";
    return [{ artifact, waiting, publishedAt: head.publishedAt }];
  });
}

/** Open threads on each artifact, as its card counts them. */
export async function openCounts({ db }: Pick<Deps, "db">, list: Ids): Promise<Map<string, number>> {
  if (list.length === 0) return new Map();
  const rows = await db
    .select({ artifactId: threads.artifactId, n: count() })
    .from(threads)
    .where(and(inArray(threads.artifactId, idsOf(list)), eq(threads.status, "open")))
    .groupBy(threads.artifactId);
  return new Map(rows.map((row) => [row.artifactId, row.n]));
}

const byVersion = <T extends { versionId: string }>(rows: T[]) => Map.groupBy(rows, (row) => row.versionId);

/** Status, counts and cover for a set of artifacts, in as few queries as possible (02, "Derived state"). */
export async function buildCards(
  deps: Deps,
  caller: Caller,
  list: LoadedArtifact[],
): Promise<ArtifactCard[]> {
  if (list.length === 0) return [];
  const { db } = deps;
  const draftIds = [
    ...new Set(list.filter(({ row }) => row.latestVersion === 0).map(({ row }) => row.publisherId)),
  ];
  const recent = db
    .select({
      id: versions.id,
      artifactId: versions.artifactId,
      n: versions.n,
      agent: versions.agent,
      publishedAt: versions.publishedAt,
      publisher: people.name,
      summary: versions.summary,
      rank: sql<number>`row_number() over (partition by ${versions.artifactId} order by ${versions.n} desc)`.as(
        "rank",
      ),
    })
    .from(versions)
    .innerJoin(people, eq(people.id, versions.publishedBy))
    .where(and(inArray(versions.artifactId, idsOf(list)), isNull(versions.deletedAt)))
    .as("recent");

  const [versionRows, reviews, open, draftPublishers] = await Promise.all([
    // The latest, and the one it's compared with.
    db.select().from(recent).where(lte(recent.rank, 2)).orderBy(desc(recent.n)),
    reviewsOf(deps, caller, list),
    openCounts(deps, list),
    draftIds.length
      ? db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, draftIds))
      : [],
  ]);

  const latestByArtifact = Map.groupBy(versionRows, (version) => version.artifactId);
  const heads = versionRows.map(({ id }) => id);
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

  const framesOf = byVersion(frameRows);
  const pagesOf = byVersion(pageRows);
  const boardsOf = byVersion(boardCovers);

  return list.flatMap(({ row, project }) => {
    const [latest, previous] = latestByArtifact.get(row.id) ?? [];
    if (!latest) {
      if (row.latestVersion !== 0) return [];
      return [
        {
          id: row.id,
          project: project.slug,
          projectName: project.name,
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
    const kind = statusKind(latest, reviews);
    const status: ArtifactCard["status"] =
      kind === "approved"
        ? { kind, version: latest.n }
        : kind === "with_agent"
          ? { kind, agent: latest.agent ? agentLabel(latest.publisher, latest.agent) : latest.publisher }
          : { kind };

    const own = framesOf.get(latest.id) ?? [];
    const changedFrames = previous
      ? changes(frameHashes(framesOf.get(previous.id) ?? []), frameHashes(own)).changed.length
      : 0;
    const ownPages = pagesOf.get(latest.id) ?? [];
    const sortedFrames = [...own].sort((a, b) => a.y - b.y || a.x - b.x);
    const image = ({ hash, width, height }: { hash: string; width?: number; height?: number }) => ({
      renderHash: hash,
      w: width,
      h: height,
    });
    const frameImage = (frame: (typeof own)[number]) =>
      image({ hash: frame.renders.thumb, width: frame.w, height: frame.h });
    const thumbnail = boardsOf.get(latest.id)?.[0]?.renders?.thumbnail;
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
        projectName: project.name,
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
          open: open.get(row.id) ?? 0,
          repliesToYou: reviews.replies.get(row.id) ?? 0,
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
