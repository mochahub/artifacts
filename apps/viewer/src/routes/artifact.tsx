import type { Artifact } from "@artifacts/schema";
import { ChevronLeft } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import { useLocation, useRoute } from "preact-iso";
import { useArtifactAddress } from "../components/artifact-address.ts";
import { Gate, Loaded } from "../components/loaded.tsx";
import { LoadFailed, PlaceholderPage } from "../components/placeholder.tsx";
import { Shell } from "../components/shell.tsx";
import { TypeIcon } from "../components/type-icon.tsx";
import { artifactApi, artifactHref, projectHref } from "../paths.ts";
import { usePoll } from "../poll.ts";
import { useTitle } from "../title.ts";

/**
 * An artifact's own address. Like any web page it opens straight onto the work: its first changed page,
 * or its first page, with other pages shown in the content area and share, decide and versions in the
 * corner sheet. Only an artifact still being made has a screen of its own here.
 */
export function ArtifactPage() {
  const { params } = useRoute();
  const { route } = useLocation();
  const project = params.project ?? "";
  const remote = usePoll<Artifact>(artifactApi({ project, slug: params.artifact ?? "" }), 10_000, {
    fresh: true,
  });
  // Another artifact's detail must not stand in for this one while it loads: the shape does.
  const artifact = remote.loading ? null : remote.data.value;
  useArtifactAddress(artifact, params.project ?? "", params.artifact ?? "");
  useTitle(artifact?.title);
  const first = artifact?.pages.find((page) => page.changed) ?? artifact?.pages[0];
  const target = artifact?.project === project && first ? artifactHref(artifact, first.key) : null;
  useEffect(() => {
    // Carry the query and fragment so edit links and anchors land on the chosen page.
    if (target) route(`${target}${location.search}${location.hash}`, true);
  }, [target]);
  if (target) return <PlaceholderPage />;
  const frame = (inner: ComponentChildren) => (
    <Shell>
      <a class="back" href={projectHref(project)}>
        <ChevronLeft />
        Back
      </a>
      {inner}
    </Shell>
  );
  return (
    <Gate from={[remote]}>
      <Loaded
        from={[remote]}
        value={artifact}
        placeholder={<PlaceholderPage />}
        failed={(retry) => frame(<LoadFailed retry={retry} />)}
      >
        {(artifact) => <BeingMade artifact={artifact} />}
      </Loaded>
    </Gate>
  );
}

/** Started from a tile, with no version yet: the agent is still making it. */
function BeingMade({ artifact }: { artifact: Artifact }) {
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
