import type { Artifact, DataScope, Thread, VersionPageOf } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { Ellipsis } from "lucide-preact";
import { useMemo } from "preact/hooks";
import { ArtifactSheet } from "../components/artifact-sheet.tsx";
import type { Remote } from "../poll.ts";
import type { Draft } from "../review/sheets.tsx";
import { useReview } from "../review/use-review.tsx";
import { CommentMode, usePrototypeAnchors } from "./comment-mode.tsx";
import { LiveFrame, SavedNotice } from "./frame.tsx";
import { type Point, PrototypePins } from "./pins.tsx";

import "./prototype.css";

export type PrototypePage = VersionPageOf<"prototype">;

type Props = {
  artifact: Artifact;
  page: PrototypePage;
  version: number;
  threads: Remote<Thread[]>;
  onChanged(): void;
};

/** A free-form page fills the window, with review controls behind its corner button. */
export function PrototypeView({ artifact, page, version, threads, onChanged }: Props) {
  const scope = useSignal<DataScope | null>(null);
  const pages = useSignal(false);
  const title = page.title ?? page.key;
  const review = useReview<Draft & { pin?: Point }>({
    artifact,
    page: page.key,
    version,
    threads,
    openPosted: true,
    where: () => title,
  });
  const current = threads.data.value;
  const open = current?.filter((thread) => thread.status === "open").length ?? 0;
  const anchored = useMemo(
    () =>
      (current ?? []).flatMap(({ id, pageKey, anchor }) =>
        pageKey === page.key && anchor?.type === "dom" ? [{ id, anchor }] : [],
      ),
    [current, page.key],
  );
  const pins = usePrototypeAnchors(anchored, (anchor, point) => {
    review.draft.value = {
      pageKey: page.key,
      anchor,
      where: title,
      quote: anchor?.quote?.exact,
      pin: anchor ? point : undefined,
    };
  });
  const canComment =
    artifact.permissions.comment && !artifact.archivedAt && version === artifact.latestVersion;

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
          onFrameLoad={pins.onFrameLoad}
          onAnchor={pins.onAnchor}
        />
        <PrototypePins
          threads={review.all}
          positions={pins.positions}
          draft={review.draft.value?.pin}
          onOpen={(thread) => {
            review.openId.value = thread.id;
          }}
        />
        {pins.picking && <CommentMode at={pins.at} cancel={pins.cancel} />}
      </div>
      {!pins.picking && !review.draft.value && (
        <button
          type="button"
          class="corner"
          aria-label="More"
          title={`${artifact.title}, v${version}: pages, share and versions`}
          onClick={() => {
            pages.value = true;
          }}
        >
          <Ellipsis />
          {open > 0 && <b class="count">{open}</b>}
        </button>
      )}
      {pages.value && (
        <ArtifactSheet
          artifact={artifact}
          current={page.key}
          version={version}
          onChanged={onChanged}
          onClose={() => {
            pages.value = false;
          }}
          onComment={
            canComment
              ? () => {
                  pages.value = false;
                  pins.start();
                }
              : undefined
          }
          onComments={
            review.all.length
              ? () => {
                  pages.value = false;
                  review.listOpen.value = true;
                }
              : undefined
          }
        />
      )}
      {review.sheets}
    </div>
  );
}
