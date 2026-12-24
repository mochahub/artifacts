import type { Artifact, Thread, VersionDetail, VersionPage } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { useLocation, useRoute } from "preact-iso";
import { ArtifactSheet } from "../components/artifact-sheet.tsx";
import { Gate, Loaded, NotFound } from "../components/loaded.tsx";
import type { PageMenu } from "../components/more-button.tsx";
import { showOpening } from "../components/opening.ts";
import { noteFor, noteSlot, type PageNote } from "../components/page-note.ts";
import { LoadFailed, PlaceholderPage } from "../components/placeholder.tsx";
import { VersionSheet } from "../components/version-sheet.tsx";
import { useEvents } from "../events.ts";
import { agentShort, shortDate } from "../format.ts";
import { offline } from "../online.ts";
import { articleUrl, artifactHref, versionUrl } from "../paths.ts";
import { type Remote, recall, usePoll } from "../poll.ts";
import { useTitle } from "../title.ts";
import { held } from "./held.ts";
import { prepare } from "./prepare.ts";
import { ArticleView, CanvasView, GalleryView, PrototypeView } from "./views.ts";

// With this chunk, for the moves that lead here (components/hold-location.tsx).
export { prepare };

/** One page of an artifact, in the page area of the shell around it (routes/artifact.tsx). */
export function PageRoute({ remote, artifact }: { remote: Remote<Artifact>; artifact: Artifact | null }) {
  const { params } = useRoute();
  const { query, route } = useLocation();
  const pinned = Number(params.n ?? query.v) || null;
  const latest = artifact?.latestVersion ?? null;
  // A version published while someone reads waits for them to press Refresh: swapping the page under
  // them would throw away a comment they're writing. Their own changes, and the first version of an
  // artifact being made, are followed straight away.
  useEffect(
    () => () => {
      held.value = null;
    },
    [],
  );
  const holding = !pinned && artifact && latest && held.value?.artifact === artifact.id && held.value.version;
  const version = pinned ?? (holding || latest);
  useEffect(() => {
    if (!artifact || !latest || pinned) return;
    // Another artifact, the first version of this one, or a held version since deleted.
    if (held.value?.artifact !== artifact.id || !held.value.version || held.value.version > latest) {
      held.value = { artifact: artifact.id, version: latest };
    }
  }, [artifact?.id, latest, pinned]);
  // The version on screen stays until the newer one can be drawn, and for good if it doesn't come.
  const following = useSignal(false);
  const follow = async () => {
    const newest = remote.data.peek();
    if (!newest?.latestVersion || newest.latestVersion === held.peek()?.version) return;
    const next = { artifact: newest.id, version: newest.latestVersion };
    const place = { project: newest.project, slug: newest.slug, page: params.page ?? null };
    const waiting = prepare({ ...place, pinned: next.version }, { ...place, pinned: null });
    if (waiting) {
      showOpening(waiting);
      await waiting;
    }
    // Moved on to another artifact meanwhile, or that version's details didn't come.
    if (held.peek()?.artifact === next.artifact && recall(versionUrl(next.artifact, next.version)))
      held.value = next;
  };
  const changed = async ({ stay = false } = {}) => {
    following.value = !stay;
    await remote.refresh();
    if (!stay) await follow();
    following.value = false;
  };
  const detail = usePoll<VersionDetail>(
    artifact && version ? versionUrl(artifact.id, version) : null,
    3_600_000,
  );
  const threads = usePoll<Thread[]>(artifact ? `/api/artifacts/${artifact.id}/threads` : null, 10_000);
  useEvents(artifact?.id, () => {
    remote.refresh();
    threads.refresh();
  });
  const loaded = detail.loading ? null : detail.data.value;
  const key = params.page ?? artifact?.pages[0]?.key;
  const page = loaded?.pages.find((entry) => entry.key === key);
  // Asked for beside the version when the page is known to be an article, and shown with it.
  const kind = page?.kind ?? artifact?.pages.find((entry) => entry.key === key)?.kind;
  const text = usePoll<string>(
    artifact && version && key && kind === "article" ? articleUrl(artifact.id, version, key) : null,
    3_600_000,
    { text: true },
  );
  useTitle(page?.title ?? (page ? page.key : null), artifact?.title);
  // A page only the newer version has opens in that version.
  const newer = !pinned && loaded && params.page && !page && version !== latest;
  useEffect(() => {
    if (newer && artifact && latest) held.value = { artifact: artifact.id, version: latest };
  }, [newer]);
  // An artifact that folded a page into another keeps its old links alive: the latest version opens
  // where the artifact itself does. A pinned version never had the page, so that one isn't found.
  // A remembered answer can be older than the page, so the address is only given up on a fresh one.
  const missing =
    artifact && loaded && !pinned && params.page && !page && !newer
      ? `${artifact.id}/${artifact.latestVersion}/${params.page}`
      : null;
  const confirmed = useSignal<string | null>(null);
  useEffect(() => {
    if (!missing) return;
    let current = true;
    remote.refresh().then(() => {
      if (current) confirmed.value = missing;
    });
    return () => {
      current = false;
    };
  }, [missing]);
  const gone = artifact && missing && confirmed.value === missing ? artifactHref(artifact) : null;
  useEffect(() => {
    if (gone) route(gone, true);
  }, [gone]);

  const note = noteFor(
    artifact && latest && version
      ? {
          version,
          // A reader's own change is on its way to them: nothing to press.
          latest: following.value && !pinned ? version : latest,
          pinned: !!pinned,
          // The artifact is read again on every event, so the newest publisher is already here.
          publisher: agentShort(artifact.agent ?? artifact.publishedBy),
          archivedOn: artifact.archivedAt && shortDate(artifact.archivedAt),
        }
      : null,
    offline.value,
  );

  return (
    <>
      <Note note={note} page={artifact && page ? `${artifact.id}/${page.key}` : null}>
        {note?.action === "refresh" && (
          <button type="button" class="vchip" onClick={follow}>
            Refresh
          </button>
        )}
        {note?.action === "open" && artifact && (
          <a
            class="vchip"
            href={artifactHref(artifact, params.page)}
            onClick={() => {
              if (latest) held.value = { artifact: artifact.id, version: latest };
            }}
          >
            Open v{latest}
          </a>
        )}
      </Note>
      <Gate from={[remote, detail]}>
        <Loaded
          from={[remote, detail]}
          // Threads load beside the detail; the last artifact's pins must not land on this one's frames.
          value={
            artifact && loaded && version && !threads.loading && !text.loading
              ? { artifact, loaded, version }
              : null
          }
          placeholder={<PlaceholderPage />}
          failed={(retry) => (
            <main class="screen">
              <LoadFailed retry={retry} />
            </main>
          )}
        >
          {({ artifact, loaded, version }) =>
            page ? (
              <PageView
                artifact={artifact}
                page={page}
                pages={loaded.pages}
                pinned={pinned}
                version={version}
                previous={loaded.previous}
                threads={threads}
                text={text}
                onChanged={changed}
                onLatest={changed}
              />
            ) : (missing || newer) && !remote.error.value ? (
              <PlaceholderPage />
            ) : (
              <NotFound />
            )
          }
        </Loaded>
      </Gate>
    </>
  );
}

function PageView({
  artifact,
  page,
  pages: siblings,
  pinned,
  version,
  previous,
  threads,
  text,
  onChanged,
  onLatest,
}: {
  artifact: Artifact;
  page: VersionPage;
  pages: readonly VersionPage[];
  pinned: number | null;
  version: number;
  previous: number | null;
  threads: Remote<Thread[]>;
  text: Remote<string>;
  onChanged(options?: { stay?: boolean }): void;
  onLatest(): void;
}) {
  const pages = useSignal<HTMLButtonElement | null>(null);
  const menu = useSignal<PageMenu>({});
  const versions = useSignal(false);
  const close = () => {
    pages.value = null;
  };
  const chrome = {
    threads,
    onLatest,
    // A version held back from a newer one is still the one being reviewed: comments stay open on it.
    latest: !pinned || pinned === artifact.latestVersion,
    onPages(anchor: HTMLButtonElement, own: PageMenu = {}) {
      menu.value = own;
      pages.value = anchor;
    },
    onVersions() {
      versions.value = true;
    },
  };
  return (
    <>
      {page.kind === "prototype" ? (
        <PrototypeView
          // Not the page: a link to the page beside this one navigates the frame that is already here.
          key={`${artifact.id}/${version}`}
          artifact={artifact}
          page={page}
          pages={siblings}
          pinned={pinned}
          version={version}
          threads={threads}
          onChanged={onChanged}
        />
      ) : page.kind === "gallery" ? (
        <GalleryView
          artifact={artifact}
          page={page}
          version={version}
          onPages={chrome.onPages}
          onVersions={chrome.onVersions}
        />
      ) : page.kind === "article" ? (
        <ArticleView
          key={`${artifact.id}/${page.key}`}
          artifact={artifact}
          page={page}
          version={version}
          previous={previous}
          text={text}
          {...chrome}
        />
      ) : (
        <CanvasView
          artifact={artifact}
          page={page}
          pages={siblings}
          pinned={pinned}
          version={version}
          {...chrome}
        />
      )}
      {page.kind !== "prototype" && pages.value && (
        <ArtifactSheet
          anchor={pages.value}
          artifact={artifact}
          current={page.key}
          version={version}
          onChanged={onChanged}
          onClose={close}
          tools={menu.value.tools}
          onComment={
            menu.value.onComment
              ? () => {
                  close();
                  menu.value.onComment?.();
                }
              : undefined
          }
          onComments={
            menu.value.onComments
              ? () => {
                  close();
                  menu.value.onComments?.();
                }
              : undefined
          }
        />
      )}
      {versions.value && (
        <VersionSheet
          artifact={artifact}
          onClose={() => {
            versions.value = false;
          }}
        />
      )}
    </>
  );
}

/**
 * The line under the bar, from what this page is. It takes its room once, and what is being read stays
 * where it was on screen: at the top of an article that room comes out of the space above the words.
 */
function Note({
  note,
  page,
  children,
}: {
  note: PageNote | null;
  page: string | null;
  children?: ComponentChildren;
}) {
  const was = useRef({ page, shown: !!note });
  const shown = !!note;
  useLayoutEffect(() => {
    const { page: before, shown: did } = was.current;
    was.current = { page, shown };
    if (!page || before !== page || did === shown) return;
    const root = document.documentElement;
    const height = 44;
    // Browsers that hold the reader's place by themselves would count it twice.
    root.style.overflowAnchor = "none";
    scrollBy(0, shown ? height : -height);
    const timer = setTimeout(() => {
      root.style.overflowAnchor = "";
    }, 100);
    return () => clearTimeout(timer);
  }, [page, shown]);
  if (!note || !noteSlot.value) return null;
  return createPortal(
    <>
      <span>
        {note.text}
        {note.aside && <span class="aside"> {note.aside}</span>}
      </span>
      {children}
    </>,
    noteSlot.value,
  );
}
