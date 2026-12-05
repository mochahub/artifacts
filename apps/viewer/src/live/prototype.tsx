import type { Artifact, DataScope, VersionPageOf } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { Ellipsis } from "lucide-preact";
import { LiveFrame, SavedNotice } from "./frame.tsx";

export type PrototypePage = VersionPageOf<"prototype">;

type Props = {
  artifact: Artifact;
  page: PrototypePage;
  version: number;
  open: number;
  onPages(): void;
};

/**
 * A free-form page fills the window, like any web page. The viewer keeps one small button in the corner,
 * which opens everything else in a sheet, so it never sits over the page's own navigation.
 */
export function PrototypeView({ artifact, page, version, open, onPages }: Props) {
  const scope = useSignal<DataScope | null>(null);
  return (
    <div class="proto">
      <SavedNotice scope={scope.value} place="notice" />
      <div class="stage">
        <LiveFrame
          artifact={artifact}
          version={version}
          path={page.meta.livePath ?? ""}
          onUse={(used) => {
            scope.value = used;
          }}
        />
      </div>
      <button
        type="button"
        class="corner"
        aria-label={`${artifact.title}, v${version}: pages, share and versions`}
        onClick={onPages}
      >
        <Ellipsis />
        {open > 0 && <b class="count">{open}</b>}
      </button>
    </div>
  );
}
