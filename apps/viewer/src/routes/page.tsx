import type { Artifact, Thread, VersionDetail, VersionPage } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { useLocation, useRoute } from "preact-iso";
import { ArtifactSheet } from "../components/artifact-sheet.tsx";
import { lazyView } from "../components/lazy-view.tsx";
import { Gate, Loaded, NotFound } from "../components/loaded.tsx";
import type { PageMenu } from "../components/more-button.tsx";
import { LoadFailed, PlaceholderPage } from "../components/placeholder.tsx";
import { VersionSheet } from "../components/version-sheet.tsx";
import { useEvents } from "../events.ts";
import { agentShort } from "../format.ts";
import { artifactHref } from "../paths.ts";
import { type Remote, usePoll } from "../poll.ts";
import { useTitle } from "../title.ts";

const PrototypeView = lazyView(() => import("../live/prototype.tsx").then((m) => m.PrototypeView));
const CanvasView = lazyView(() => import("../canvas/view.tsx").then((m) => m.CanvasView));
const ArticleView = lazyView(() => import("../article/view.tsx").then((m) => m.ArticleView));
const GalleryView = lazyView(() => import("../gallery/view.tsx").then((m) => m.GalleryView));

/** One page of an artifact, in the page area of the shell around it (routes/artifact.tsx). */
export function PageRoute({ remote, artifact }: { remote: Remote<Artifact>; artifact: Artifact | null }) {
  const { params } = useRoute();
  const { query, route } = useLocation();
  const pinned = Number(params.n ?? query.v) || null;
  const latest = artifact?.latestVersion ?? null;
  // A version published while someone reads waits for them to press Refresh: swapping the page under
  // them would throw away a comment they're writing. Their own changes, and the first version of an
  // artifact being made, are followed straight away.
  const held = useSignal<{ artifact: string; version: number } | null>(null);
  const holding = !pinned && artifact && latest && held.value?.artifact === artifact.id && held.value.version;
  const version = pinned ?? (holding || latest);
  useEffect(() => {
    if (!artifact || !latest || pinned) return;
    // Another artifact, the first version of this one, or a held version since deleted.
    if (held.value?.artifact !== artifact.id || !held.value.version || held.value.version > latest) {
      held.value = { artifact: artifact.id, version: latest };
    }
  }, [artifact?.id, latest, pinned]);
  const follow = () => {
    if (artifact && latest) held.value = { artifact: artifact.id, version: latest };
  };
  const changed = ({ stay = false } = {}) => remote.refresh().then(stay ? undefined : follow);
  const detail = usePoll<VersionDetail>(
    artifact && version ? `/api/artifacts/${artifact.id}/versions/${version}` : null,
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
  useTitle(page?.title ?? (page ? page.key : null), artifact?.title);
  // A page only the newer version has opens in that version.
  const newer = !pinned && loaded && params.page && !page && version !== latest;
  useEffect(() => {
    if (newer) follow();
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

  return (
    <Gate from={[remote, detail]}>
      <Loaded
        from={[remote, detail]}
        // Threads load beside the detail; the last artifact's pins must not land on this one's frames.
        value={artifact && loaded && version && !threads.loading ? { artifact, loaded, version } : null}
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
      {artifact && latest && version && !pinned && latest > version && (
        <NewVersion artifact={artifact} latest={latest} onRefresh={follow} />
      )}
    </Gate>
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
        <ArticleView artifact={artifact} page={page} version={version} previous={previous} {...chrome} />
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

/** In the corner: a newer version is out, and the reader loads it when they're ready. */
function NewVersion({
  artifact,
  latest,
  onRefresh,
}: {
  artifact: Artifact;
  latest: number;
  onRefresh(): void;
}) {
  // The artifact is read again on every event, so the newest publisher is already here.
  const who = agentShort(artifact.agent ?? artifact.publishedBy);
  return (
    <div class="new-version" role="status">
      <span>
        {who} published v{latest}. Finish what you're writing, then refresh.
      </span>
      <button type="button" onClick={onRefresh}>
        Refresh
      </button>
    </div>
  );
}
