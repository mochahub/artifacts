import type { Artifact, DataScope, Thread, VersionPage, VersionPageOf } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import type { RefObject } from "preact";
import { useEffect, useMemo, useRef } from "preact/hooks";
import { ArtifactSheet } from "../components/artifact-sheet.tsx";
import { MoreButton } from "../components/more-button.tsx";
import type { Remote } from "../poll.ts";
import { pinned } from "../review/pinned.ts";
import { SelectionButton } from "../review/selection-button.tsx";
import type { Draft } from "../review/sheets.tsx";
import { isModalOpen, useCommentShortcut } from "../review/shortcut.ts";
import { useReview } from "../review/use-review.tsx";
import type { AnchorMessage } from "./bridge.ts";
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
  onChanged(options?: { stay?: boolean }): void;
};

/** What the review of the page on show does with the frame: that it loaded, and what it says about places in it. */
type FrameEvents = { onFrameLoad(iframe: HTMLIFrameElement): void; onAnchor(message: AnchorMessage): void };

/**
 * A free-form page fills the page area. The frame stays from one free-form page to the next and only
 * navigates; the review beside it is one page's own, so it starts afresh with each.
 */
export function PrototypeView({ artifact, page, pages, pinned, version, threads, onChanged }: Props) {
  const scope = useSignal<DataScope | null>(null);
  const review = useRef<FrameEvents | null>(null);
  useEffect(() => {
    scope.value = null;
  }, [page.key]);
  return (
    <div class="proto">
      <SavedNotice scope={scope.value} />
      <div class="stage">
        <LiveFrame
          artifact={artifact}
          version={version}
          path={page.meta.livePath ?? ""}
          page={page.key}
          pages={pages}
          pinned={pinned}
          onUse={(used) => {
            scope.value = used;
          }}
          onFrameLoad={(iframe) => review.current?.onFrameLoad(iframe)}
          onAnchor={(message) => review.current?.onAnchor(message)}
        />
        <PageReview
          key={page.key}
          frame={review}
          artifact={artifact}
          page={page}
          version={version}
          pinnedVersion={pinned}
          threads={threads}
          onChanged={onChanged}
        />
      </div>
    </div>
  );
}

/** Comments on one page, laid over the frame, and the page's More. */
function PageReview({
  frame,
  artifact,
  page,
  version,
  pinnedVersion,
  threads,
  onChanged,
}: Pick<Props, "artifact" | "page" | "version" | "threads" | "onChanged"> & {
  pinnedVersion?: number | null;
  frame: RefObject<FrameEvents | null>;
}) {
  const menu = useSignal<HTMLButtonElement | null>(null);
  const title = page.title ?? page.key;
  const review = useReview<Draft & { pin?: Point }>({
    artifact,
    page: page.key,
    version,
    threads,
    where: () => title,
    onShow(thread) {
      if (thread.anchor?.type === "dom") pins.show(thread.anchor);
    },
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
  // An older version in the address is for reading. One held back from a newer publish while the
  // reader finishes (routes/page.tsx) is still open for comments.
  const canComment =
    artifact.permissions.comment &&
    !artifact.archivedAt &&
    (!pinnedVersion || pinnedVersion === artifact.latestVersion);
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
  frame.current = {
    onFrameLoad: pins.onFrameLoad,
    onAnchor(message) {
      if (message.kind === "anchor.comment") toggleComment();
      else pins.onAnchor(message);
    },
  };

  return (
    <>
      <PrototypePins
        threads={review.all.filter((thread) => pinned(thread, review.openId.value))}
        positions={pins.positions}
        openId={review.openId.value}
        draft={review.draft.value?.pin}
        onOpen={(thread) => {
          review.openId.value = thread.id;
        }}
      />
      {pins.picking && <CommentMode at={pins.at} cancel={pins.cancel} />}
      {canComment && pins.selected && !pins.picking && !review.draft.value && (
        <SelectionButton
          first={pins.selected.first}
          last={pins.selected.last}
          onClick={pins.commentOnSelection}
        />
      )}
      {!pins.picking && !review.draft.value && (
        <MoreButton
          open={open}
          title={`${artifact.title}, v${version}: comments, share and versions`}
          onClick={(anchor) => {
            menu.value = anchor;
          }}
        />
      )}
      {menu.value && (
        <ArtifactSheet
          anchor={menu.value}
          artifact={artifact}
          current={page.key}
          version={version}
          onChanged={onChanged}
          onClose={() => {
            menu.value = null;
          }}
          onComment={
            canComment
              ? () => {
                  menu.value = null;
                  pins.start();
                }
              : undefined
          }
          onComments={
            review.all.length
              ? () => {
                  menu.value = null;
                  review.listOpen.value = true;
                }
              : undefined
          }
        />
      )}
      {review.sheets}
    </>
  );
}
