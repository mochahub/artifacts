import type { Artifact, VersionDetail, VersionPage } from "@artifacts/schema";
import type { Place } from "../components/place.ts";
import { baseFor, warmFrame } from "../live/warm.ts";
import { articleUrl, artifactApi, artifactHref, boardUrl, renderUrl, versionUrl } from "../paths.ts";
import { fetchAhead, isAhead, recall } from "../poll.ts";
import { held } from "./held.ts";
import { viewOf } from "./views.ts";

/** An artifact already seen can open on what is remembered if the server takes longer than this to say. */
const RECHECK_MS = 500;
/** Pictures are worth this much of a wait; after it they arrive on the page. */
const PICTURES_MS = 1_200;
/** What an overview shows of a canvas at once. The rest are small and come behind it. */
const PICTURES = 24;

const within = (work: Promise<unknown>, ms: number) =>
  Promise.race([work, new Promise((done) => setTimeout(done, ms))]);

/** Where a move ends, once everything is here. */
export type Landing = {
  /** The address to go on to, when this one only stands for another. */
  to?: string;
  /** The version to be on, when it isn't the one being read. */
  held?: { artifact: string; version: number };
};

/** Pages whose first look has been fetched, so going back to one waits for nothing. */
const looked = new Set<string>();

const picture = (url: string) => {
  const image = new Image();
  image.src = url;
  return image.decode().catch(() => {});
};

/**
 * Fetches what a page needs to be drawn whole, so the page before it can stay up until then: its artifact,
 * version, comments and code, and an article's text, a canvas's pictures or a free-form page's address.
 * What is all here already is answered at once. Otherwise a promise that never rejects: what didn't come
 * is the new page's to say. An artifact's own address leads on to its first changed page, in the latest
 * version. With `recheck`, an artifact come to from elsewhere is asked for again even if it is remembered,
 * so a press opens its newest version; Back returns to what was there.
 */
export function prepare(
  place: Place,
  from: Place | null,
  { recheck = true, latest = false } = {},
): Landing | Promise<Landing> {
  const asked = new Set<string>();
  const ask = <T>(waiting: Promise<unknown>[], path: string, { fresh = false, text = false } = {}) => {
    const known = recall<T>(path);
    if (known !== undefined && (!fresh || isAhead(path))) return known;
    if (!asked.has(path)) {
      asked.add(path);
      const answer = fetchAhead<T>(path, { text });
      waiting.push(known === undefined ? answer : within(answer, RECHECK_MS));
    }
    return known ?? null;
  };

  /** What is still on its way, or where to go once nothing is. */
  const look = (): Promise<unknown> | Landing => {
    const waiting: Promise<unknown>[] = [];
    const settled = () => (waiting.length > 0 ? Promise.all(waiting) : {});
    const arriving = from?.project !== place.project || from.slug !== place.slug;
    const artifact = ask<Artifact>(waiting, artifactApi(place), {
      fresh: (arriving && recheck) || place.page === null,
    });
    if (!artifact || waiting.length > 0 || artifact.pages.length === 0) return settled();

    const base = `/api/artifacts/${artifact.id}`;
    const opening = place.page === null && !place.pinned;
    const first = artifact.pages.find((page) => page.changed) ?? artifact.pages[0];
    const key = place.page ?? (opening ? first?.key : artifact.pages[0]?.key);
    ask(waiting, `${base}/threads`);

    let version = place.pinned ?? artifact.latestVersion;
    // Whoever is on a held version stays on it from page to page, unless the page is only in the newer one.
    if (!place.pinned && !opening && !latest && held.peek()?.artifact === artifact.id)
      version = held.peek()?.version || version;
    let detail = ask<VersionDetail>(waiting, versionUrl(artifact.id, version));
    let page = detail?.pages.find((entry) => entry.key === key);
    if (detail && !page && !place.pinned && version !== artifact.latestVersion) {
      version = artifact.latestVersion;
      detail = ask<VersionDetail>(waiting, versionUrl(artifact.id, version));
      page = detail?.pages.find((entry) => entry.key === key);
    }
    // Most often the version's page is the kind the artifact says, and then its text needn't wait to be told.
    const kind = page?.kind ?? artifact.pages.find((entry) => entry.key === key)?.kind;
    if (kind && key) {
      const view = viewOf(kind);
      if (!view.ready() && !asked.has(kind)) {
        asked.add(kind);
        waiting.push(view.preload().catch(() => {}));
      }
      if (kind === "article") ask<string>(waiting, articleUrl(artifact.id, version, key), { text: true });
    }
    if (page) firstLook(waiting, artifact, version, page);
    if (waiting.length > 0) return settled();

    // The version before is for the changes only: it is on its way, and nothing waits for it.
    if (page?.kind === "article" && detail?.previous)
      void fetchAheadOnce(articleUrl(artifact.id, detail.previous, page.key));
    if (opening && first) return { to: artifactHref(artifact, first.key) };
    const reading = held.peek();
    return detail && !place.pinned && reading?.artifact === artifact.id && reading.version !== version
      ? { held: { artifact: artifact.id, version } }
      : {};
  };

  const firstLook = (waiting: Promise<unknown>[], artifact: Artifact, version: number, page: VersionPage) => {
    const id = `${artifact.id}/${version}/${page.key}`;
    if (page.kind === "prototype") {
      const token = asked.has(id) ? null : warmFrame(artifact.id, version);
      if (token) waiting.push(token);
    } else if (page.kind !== "article") {
      if (page.meta.board) ask(waiting, boardUrl(artifact.id, version));
      if (looked.has(id)) return;
      looked.add(id);
      const shown = page.frames
        .slice(0, PICTURES)
        .map((frame) => picture(renderUrl(artifact.id, frame.renders.thumb)));
      if (shown.length > 0) waiting.push(within(Promise.all(shown), PICTURES_MS));
    }
    asked.add(id);
  };

  const now = look();
  if (!(now instanceof Promise)) return now;
  return (async () => {
    let next: ReturnType<typeof look> = now;
    while (next instanceof Promise) {
      await next;
      next = look();
    }
    return next;
  })();
}

/** Whether a page of a version can be drawn from what is here. A canvas's pictures each say it if not. */
export function isHere(artifactId: string, version: number, key: string | undefined) {
  const detail = recall<VersionDetail>(versionUrl(artifactId, version));
  const page = detail?.pages.find((entry) => entry.key === key);
  if (!page) return !!detail;
  if (!viewOf(page.kind).ready()) return false;
  if (page.kind === "article") return recall(articleUrl(artifactId, version, page.key)) !== undefined;
  if (page.kind === "prototype") return baseFor(artifactId, version) !== null;
  return !page.meta.board || recall(boardUrl(artifactId, version)) !== undefined;
}

const fetchAheadOnce = (path: string) =>
  recall(path) === undefined ? fetchAhead(path, { text: true }) : undefined;
