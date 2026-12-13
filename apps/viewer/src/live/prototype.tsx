import type { Artifact, DataScope, Thread, VersionPage, VersionPageOf } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { useMemo } from "preact/hooks";
import { ArtifactSheet } from "../components/artifact-sheet.tsx";
import { CornerButton } from "../components/corner.tsx";
import type { Remote } from "../poll.ts";
import { pinned } from "../review/pinned.ts";
import { SelectionButton } from "../review/selection-button.tsx";
import type { Draft } from "../review/sheets.tsx";
import { isModalOpen, useCommentShortcut } from "../review/shortcut.ts";
import { useReview } from "../review/use-review.tsx";
import { CommentMode, usePrototypeAnchors } from "./comment-mode.tsx";
import { LiveFrame, SavedNotice } from "./frame.tsx";
import { type Point, PrototypePins } from "./pins.tsx";

import "./prototype.css";

export type PrototypePage = VersionPageOf<"prototype">;

type Props = {
  artifact: Artifact;
  page: PrototypePage;
  /** Every page of this version: a link in the page to one of them opens it. */
  pages: readonly VersionPage[];
  /** The version in the address, when it isn't simply the latest. */
  pinned?: number | null;
  version: number;
  threads: Remote<Thread[]>;
  onChanged(): void;
};

/** A free-form page fills the window, with review controls behind its corner button. */
export function PrototypeView({
  artifact,
  page,
  pages: siblings,
  pinned: pinnedVersion,
  version,
  threads,
  onChanged,
}: Props) {
  const scope = useSignal<DataScope | null>(null);
  const pages = useSignal<HTMLButtonElement | null>(null);
  const title = page.title ?? page.key;
  const review = useReview<Draft & { pin?: Point }>({
    artifact,
    page: page.key,
    version,
    threads,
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
  const toggleComment = () => {
    if (!canComment || review.draft.value || isModalOpen()) return;
    if (pins.picking) pins.cancel();
    else if (pins.selected) pins.commentOnSelection();
    else pins.start();
  };
  useCommentShortcut({
    enabled: canComment && !review.draft.value,
    active: pins.picking,
    onStart: () => (pins.selected ? pins.commentOnSelection() : pins.start()),
    onCancel: pins.cancel,
  });

  return (
    <div class="proto">
      <SavedNotice scope={scope.value} />
      <div class="stage">
        <LiveFrame
          artifact={artifact}
          version={version}
          path={page.meta.livePath ?? ""}
          page={page.key}
          pages={siblings}
          pinned={pinnedVersion}
          onUse={(used) => {
            scope.value = used;
          }}
          onFrameLoad={pins.onFrameLoad}
          onAnchor={(data) => {
            if (data.kind === "anchor.comment") toggleComment();
            else pins.onAnchor(data);
          }}
        />
        <PrototypePins
          threads={review.all.filter((thread) => pinned(thread, review.openId.value))}
          positions={pins.positions}
          draft={review.draft.value?.pin}
          onOpen={(thread) => {
            review.openId.value = thread.id;
          }}
        />
        {pins.picking && <CommentMode at={pins.at} cancel={pins.cancel} />}
      </div>
      {canComment && pins.selected && !pins.picking && !review.draft.value && (
        <SelectionButton
          first={pins.selected.first}
          last={pins.selected.last}
          onClick={pins.commentOnSelection}
        />
      )}
      {!pins.picking && !review.draft.value && (
        <CornerButton
          open={open}
          title={`${artifact.title}, v${version}: pages, share and versions`}
          onClick={(anchor) => {
            pages.value = anchor;
          }}
        />
      )}
      {pages.value && (
        <ArtifactSheet
          anchor={pages.value}
          artifact={artifact}
          current={page.key}
          version={version}
          onChanged={onChanged}
          onClose={() => {
            pages.value = null;
          }}
          onComment={
            canComment
              ? () => {
                  pages.value = null;
                  pins.start();
                }
              : undefined
          }
          onComments={
            review.all.length
              ? () => {
                  pages.value = null;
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
