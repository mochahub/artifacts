import type { Artifact } from "@artifacts/schema";
import { ChevronLeft } from "lucide-preact";
import { useEffect, useRef } from "preact/hooks";
import { useLocation, useRoute } from "preact-iso";
import { useArtifactAddress } from "../components/artifact-address.ts";
import { ArtifactShell } from "../components/artifact-shell.tsx";
import { lazyView } from "../components/lazy-view.tsx";
import { Gate, Loaded } from "../components/loaded.tsx";
import { Note } from "../components/note-line.tsx";
import { noteFor } from "../components/page-note.ts";
import { LoadFailed, PlaceholderPage } from "../components/placeholder.tsx";
import { Shell } from "../components/shell.tsx";
import { TypeIcon } from "../components/type-icon.tsx";
import { offline } from "../online.ts";
import { artifactApi, artifactHref, projectHref } from "../paths.ts";
import { type Remote, usePoll } from "../poll.ts";
import { me } from "../session.ts";
import { useTitle } from "../title.ts";

export const PageView = lazyView(() => import("./page.tsx").then((m) => m.PageRoute));

/**
 * Every address of an artifact: its own, its pages', and a version's. One component for all of them, so
 * the bar and the rail around the page stay where they are from page to page and from artifact to
 * artifact, and only the page area waits for what it shows.
 */
export function ArtifactRoute() {
  const { params } = useRoute();
  const project = params.project ?? "";
  const slug = params.artifact ?? "";
  const opening = !params.page && !params.n;
  const remote = usePoll<Artifact>(artifactApi({ project, slug }), 10_000, { fresh: opening });
  // Another artifact's answer must not stand in for this one while it loads.
  const artifact = remote.loading ? null : remote.data.value;
  useArtifactAddress(artifact, project, slug);
  // The bar goes on naming what it can while the next artifact loads: the space they share, or both
  // when this is another address of the same one.
  const last = useRef<Artifact | null>(null);
  if (artifact) last.current = artifact;
  const known = artifact ?? (remote.loading && last.current?.project === project ? last.current : null);

  if (artifact && artifact.pages.length === 0) return <BeingMade artifact={artifact} />;
  const page = opening ? (
    <Opening remote={remote} artifact={artifact} project={project} />
  ) : (
    <PageView remote={remote} artifact={artifact} />
  );
  // Nobody signed in, and no artifact for them: there is nothing to put in a bar.
  if (!me.value && !artifact && !remote.loading) return page;
  return (
    <ArtifactShell
      place={known && { space: known, title: artifact || known.slug === slug ? known.title : null }}
      path={artifactHref({ project, slug })}
    >
      {page}
    </ArtifactShell>
  );
}

/**
 * An artifact's own address. Like any web page it opens straight onto the work: its first changed page,
 * or its first page.
 */
function Opening({
  remote,
  artifact,
  project,
}: {
  remote: Remote<Artifact>;
  artifact: Artifact | null;
  project: string;
}) {
  const { route } = useLocation();
  useTitle(artifact?.title);
  const first = artifact?.pages.find((page) => page.changed) ?? artifact?.pages[0];
  const target = artifact?.project === project && first ? artifactHref(artifact, first.key) : null;
  useEffect(() => {
    // Carry the query and fragment so edit links and anchors land on the chosen page.
    if (target) route(`${target}${location.search}${location.hash}`, true);
  }, [target]);
  return (
    <>
      <Note note={noteFor(null, offline.value)} page={null} />
      <Gate from={[remote]}>
        <Loaded
          from={[remote]}
          value={artifact}
          placeholder={<PlaceholderPage />}
          failed={(retry) => (
            <main class="screen">
              <LoadFailed retry={retry} />
            </main>
          )}
        >
          {() => <PlaceholderPage />}
        </Loaded>
      </Gate>
    </>
  );
}

/** Started from a tile, with no version yet: the agent is still making it. */
function BeingMade({ artifact }: { artifact: Artifact }) {
  useTitle(artifact.title);
  return (
    <Shell>
      <a class="back" href={projectHref(artifact.project)}>
        <ChevronLeft />
        {artifact.projectName ?? artifact.project}
      </a>
      <div class="being-made">
        <TypeIcon type={artifact.type ?? null} />
        <h1 class="h1">{artifact.title}</h1>
        <p class="agentword">Being made</p>
        <p class="ss">
          An agent is making this now. It opens here as soon as the first version is published.
        </p>
      </div>
    </Shell>
  );
}
