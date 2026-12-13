import type { Artifact, Thread, VersionDetail, VersionPage } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { lazy, useLocation, useRoute } from "preact-iso";
import { useArtifactAddress } from "../components/artifact-address.ts";
import { ArtifactNav } from "../components/artifact-nav.tsx";
import { ArtifactSheet } from "../components/artifact-sheet.tsx";
import type { PageMenu } from "../components/corner.tsx";
import { Gate, Loaded, NotFound } from "../components/loaded.tsx";
import { LoadFailed, PlaceholderPage } from "../components/placeholder.tsx";
import { VersionSheet } from "../components/version-sheet.tsx";
import { useEvents } from "../events.ts";
import { artifactApi, artifactHref } from "../paths.ts";
import { type Remote, usePoll } from "../poll.ts";
import { useTitle } from "../title.ts";

const PrototypeView = lazy(() => import("../live/prototype.tsx").then((m) => m.PrototypeView));
const CanvasView = lazy(() => import("../canvas/view.tsx").then((m) => m.CanvasView));
const ArticleView = lazy(() => import("../article/view.tsx").then((m) => m.ArticleView));
const GalleryView = lazy(() => import("../gallery/view.tsx").then((m) => m.GalleryView));

export function PageRoute() {
  const { params } = useRoute();
  const { query, route } = useLocation();
  const remote = usePoll<Artifact>(
    artifactApi({ project: params.project ?? "", slug: params.artifact ?? "" }),
    10_000,
  );
  // Another artifact's answer must not stand in for this one while it loads.
  const artifact = remote.loading ? null : remote.data.value;
  useArtifactAddress(artifact, params.project ?? "", params.artifact ?? "");
  const pinned = Number(params.n ?? query.v) || null;
  const version = pinned ?? artifact?.latestVersion ?? null;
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
  // An artifact that folded a page into another keeps its old links alive: the latest version opens
  // where the artifact itself does. A pinned version never had the page, so that one isn't found.
  // A remembered answer can be older than the page, so the address is only given up on a fresh one.
  const missing =
    artifact && loaded && !pinned && params.page && !page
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
              onChanged={remote.refresh}
            />
          ) : missing && !remote.error.value ? (
            <PlaceholderPage />
          ) : (
            <NotFound />
          )
        }
      </Loaded>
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
}: {
  artifact: Artifact;
  page: VersionPage;
  pages: readonly VersionPage[];
  pinned: number | null;
  version: number;
  previous: number | null;
  threads: Remote<Thread[]>;
  onChanged(): void;
}) {
  const pages = useSignal<HTMLButtonElement | null>(null);
  const menu = useSignal<PageMenu>({});
  const versions = useSignal(false);
  const close = () => {
    pages.value = null;
  };
  const chrome = {
    threads,
    latest: version === artifact.latestVersion,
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
      {/* A free-form page owns its whole window (08): the way Home is in the corner button's menu. */}
      {page.kind !== "prototype" && (
        <ArtifactNav
          artifact={artifact}
          variant={page.kind === "article" ? "bar" : "float"}
          onCanvas={page.kind !== "article"}
        />
      )}
      {page.kind === "prototype" ? (
        <PrototypeView
          key={`${artifact.id}/${version}/${page.key}`}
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
