import type { Artifact, CanvasFrame, DataScope, Thread, VersionPage, VersionPageOf } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { Images, Play } from "lucide-preact";
import { createPortal } from "preact/compat";
import { useEffect, useRef } from "preact/hooks";
import { BoardReader, useBoardEdit } from "../boards/reader.tsx";
import { MoreButton, type PageMenu } from "../components/more-button.tsx";
import { Sheet } from "../components/sheet.tsx";
import { LiveFrame, SavedNotice } from "../live/frame.tsx";
import { frameFromHash, frameHash, renderUrl } from "../paths.ts";
import type { Remote } from "../poll.ts";
import { pinned } from "../review/pinned.ts";
import type { Draft } from "../review/sheets.tsx";
import { useCommentShortcut } from "../review/shortcut.ts";
import { useReview } from "../review/use-review.tsx";
import { CanvasEngine, type Pin } from "./engine.ts";
import { canvasCommand } from "./keys.ts";

export type CanvasPage = VersionPageOf<"canvas" | "deck">;

type Props = {
  artifact: Artifact;
  page: CanvasPage;
  /** Every page of this version, and the version when the address pins one: a live frame's links use both. */
  pages?: readonly VersionPage[];
  pinned?: number | null;
  version: number;
  latest: boolean;
  threads: Remote<Thread[]>;
  onPages(anchor: HTMLButtonElement, menu?: PageMenu): void;
  onVersions?(): void;
  /** The reader's own edit is published: show the newest version, not the one held back (routes/page.tsx). */
  onLatest?(): void;
};

/** Lays the live page over the frame's picture, and puts the picture back on Done (08). */
function TryIt({
  artifact,
  frame,
  version,
  engine,
  page,
  pages,
  pinned,
}: {
  artifact: Artifact;
  frame: CanvasFrame;
  version: number;
  engine: CanvasEngine | null;
} & Pick<Props, "pages" | "pinned"> & { page: string }) {
  const scope = useSignal<DataScope | null>(null);
  const host = useSignal<HTMLElement | null>(null);
  useEffect(() => {
    host.value = engine?.liveHost(frame.key) ?? null;
    return () => engine?.closeLive(frame.key);
  }, [engine, frame.key, host]);
  return (
    <>
      <SavedNotice scope={scope.value} />
      {host.value &&
        createPortal(
          <LiveFrame
            artifact={artifact}
            version={version}
            path={frame.livePath as string}
            page={page}
            pages={pages}
            pinned={pinned}
            width={frame.w}
            height={frame.h}
            onUse={(used) => {
              scope.value = used;
            }}
          />,
          host.value,
        )}
    </>
  );
}

/**
 * A canvas page. A version with a native board checkpoint (`meta.board`, 14) is read by the board
 * reader; everything else, and any version whose snapshot can't be had, keeps the frame canvas exactly.
 */
export function CanvasView(props: Props) {
  const legacy = useSignal(false);
  // A wiki canvas without a native checkpoint yet: reading stays the frame canvas, and Edit seeds the
  // board draft from its frames (14, "Read compatibility and first edit").
  const edit = useBoardEdit(
    props.artifact,
    props.page.kind === "canvas" && props.page.key,
    props.latest,
    props.onLatest,
  );
  if (props.page.kind === "canvas" && props.page.meta.board && !legacy.value)
    return (
      <BoardReader
        {...props}
        onLegacy={() => {
          legacy.value = true;
        }}
      />
    );
  if (edit.editor) return edit.editor;
  return <FrameCanvas {...props} editKey={edit.key} />;
}

function FrameCanvas({
  artifact,
  page,
  pages,
  pinned: pinnedVersion,
  version,
  latest,
  threads,
  onPages,
  editKey,
}: Props & { editKey?: preact.ComponentChildren }) {
  const root = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const engine = useRef<CanvasEngine | null>(null);
  const focus = useSignal<CanvasFrame | null>(null);
  const framesOpen = useSignal(false);
  const tab = useSignal<"all" | "open" | "changed">("all");
  const commenting = useSignal(false);
  const trying = useSignal<CanvasFrame | null>(null);
  useEffect(() => {
    if (!root.current || !world.current || !overlay.current) return;
    const instance = new CanvasEngine(
      root.current,
      world.current,
      overlay.current,
      page.frames,
      page.boards,
      {
        renderUrl: (hash) => renderUrl(artifact.id, hash),
        onTap(frame, at) {
          if (!commenting.value || !frame) return;
          const x = (at.x - frame.x) / frame.w;
          const y = (at.y - frame.y) / frame.h;
          commenting.value = false;
          draft.value = {
            pageKey: page.key,
            anchor: { type: "frame", frameKey: frame.key, x, y },
            where: `${frame.board} / ${frame.title ?? frame.key}`,
            pin: { id: "draft", n: 0, frameKey: frame.key, x, y, draft: true },
          };
          // The canvas moves so the pin stays above the sheet (06).
          instance.showPoint(at.x, at.y, Math.max(120, (root.current?.clientHeight ?? 600) * 0.3));
        },
        onPin(pin) {
          if (!pin.draft) openId.value = pin.id;
        },
        onFocus(frame) {
          focus.value = frame;
          const url = new URL(location.href);
          url.hash = frame ? frameHash(frame.key) : "";
          history.replaceState(history.state, "", url);
        },
      },
    );
    engine.current = instance;
    const wanted = frameFromHash(location.hash);
    instance.fitAll();
    if (wanted) instance.focusFrame(wanted, false);

    const onKey = (event: KeyboardEvent) => {
      const command = canvasCommand(event);
      if (command === "fit") instance.fitAll(true);
      if (command === "actual") instance.zoomTo(1);
      if (command === "next") instance.step(1);
      if (command === "previous") instance.step(-1);
    };
    const onHash = () => {
      const key = frameFromHash(location.hash);
      if (key) instance.focusFrame(key);
    };
    addEventListener("keydown", onKey);
    addEventListener("hashchange", onHash);
    return () => {
      removeEventListener("keydown", onKey);
      removeEventListener("hashchange", onHash);
      instance.destroy();
      engine.current = null;
    };
  }, [page, version, artifact.id]);

  useEffect(() => {
    if (engine.current) engine.current.commenting = commenting.value;
    root.current?.classList.toggle("commenting", commenting.value);
  }, [commenting.value]);

  // After the engine starts, so a ?c= link can fly to its frame.
  const review = useReview<Draft & { pin: Pin }>({
    artifact,
    page: page.key,
    version,
    threads,
    where: (thread) =>
      page.frames.find((f) => thread.anchor?.type === "frame" && f.key === thread.anchor.frameKey)?.title ??
      page.title ??
      page.key,
    onShow(thread, from) {
      if (thread.anchor?.type !== "frame") return;
      // A link flies straight there. From a list, a thread whose frame is gone stays in the list.
      if (from === "link") engine.current?.focusFrame(thread.anchor.frameKey, false);
      else if (thread.anchorState !== "orphaned") engine.current?.focusFrame(thread.anchor.frameKey);
    },
  });
  const { all, draft, openId, listOpen } = review;
  const canComment = artifact.permissions.comment && latest;
  useCommentShortcut({
    enabled: canComment && !draft.value && !trying.value,
    active: commenting.value,
    onStart() {
      commenting.value = true;
    },
    onCancel() {
      commenting.value = false;
    },
  });

  // Pins follow the threads, polled every 10 seconds. Orphaned and resolved threads live in the list only.
  const pins: Pin[] = all.flatMap((thread) =>
    thread.anchor?.type === "frame" && thread.anchorState !== "orphaned" && pinned(thread, openId.value)
      ? [
          {
            id: thread.id,
            n: thread.n,
            frameKey: thread.anchor.frameKey,
            x: thread.anchor.x,
            y: thread.anchor.y,
            done: thread.status === "resolved",
            active: thread.id === openId.value,
          },
        ]
      : [],
  );
  useEffect(() => {
    engine.current?.setPins(draft.value ? [...pins, draft.value.pin] : pins);
  });

  const frame = focus.value;
  const boardTitle = page.boards.find((board) => board.key === frame?.board)?.title ?? "";
  const siblings = frame ? page.frames.filter((f) => f.board === frame.board) : [];
  const openOn = (key: string) =>
    all.filter((t) => t.status === "open" && t.anchor?.type === "frame" && t.anchor.frameKey === key).length;
  const shown = page.frames.filter(
    (f) => tab.value === "all" || (tab.value === "changed" ? f.changed : openOn(f.key) > 0),
  );
  const openCount = review.openCount;
  const changedCount = page.frames.filter((f) => f.changed).length;

  return (
    <div class={review.docked ? "on-canvas has-panel" : "on-canvas"}>
      <div class="cv" ref={root} role="application" aria-label={`${page.title ?? page.key} canvas`}>
        <div class="world" ref={world} />
        <div class="overlay" ref={overlay} />
      </div>
      {frame && (
        <div class="frame-caption">
          <b>{frame.title ?? frame.key}</b>
          <span>
            {boardTitle}, {siblings.findIndex((f) => f.key === frame.key) + 1} of {siblings.length}
          </span>
        </div>
      )}
      {(trying.value || editKey) && !draft.value && !commenting.value && (
        <div class="page-actions">
          {trying.value && (
            <button
              type="button"
              class="btn soft fit"
              onClick={() => {
                trying.value = null;
              }}
            >
              Done
            </button>
          )}
          {editKey}
        </div>
      )}
      {!draft.value && !commenting.value && (
        <MoreButton
          title={`${page.title ?? page.key}, ${artifact.title}, v${version}`}
          open={openCount}
          onClick={(anchor) =>
            onPages(anchor, {
              tools: [
                {
                  label: "Frames",
                  Icon: Images,
                  count: page.frames.length,
                  onClick() {
                    framesOpen.value = true;
                  },
                },
                ...(frame?.live && !trying.value
                  ? [
                      {
                        label: "Try it",
                        Icon: Play,
                        onClick: () => {
                          trying.value = frame;
                        },
                      },
                    ]
                  : []),
              ],
              onComment: canComment
                ? () => {
                    commenting.value = true;
                  }
                : undefined,
              onComments: () => {
                listOpen.value = true;
              },
            })
          }
        />
      )}
      {trying.value && (
        <TryIt
          artifact={artifact}
          frame={trying.value}
          version={version}
          engine={engine.current}
          page={page.key}
          pages={pages}
          pinned={pinnedVersion}
        />
      )}
      {commenting.value && (
        <div class="pick-hint">
          Tap the spot your comment is about
          <button
            type="button"
            class="btn soft fit"
            onClick={() => {
              commenting.value = false;
            }}
          >
            Cancel
          </button>
        </div>
      )}
      {review.sheets}
      {framesOpen.value && (
        <Sheet
          title="Frames"
          onClose={() => {
            framesOpen.value = false;
          }}
        >
          <div class="seg">
            <button
              type="button"
              aria-pressed={tab.value === "all"}
              onClick={() => {
                tab.value = "all";
              }}
            >
              All {page.frames.length}
            </button>
            <button
              type="button"
              aria-pressed={tab.value === "open"}
              onClick={() => {
                tab.value = "open";
              }}
            >
              Open {openCount}
            </button>
            <button
              type="button"
              aria-pressed={tab.value === "changed"}
              onClick={() => {
                tab.value = "changed";
              }}
            >
              Changed {changedCount}
            </button>
          </div>
          {page.boards.map((board) => {
            const list = shown.filter((f) => f.board === board.key);
            if (list.length === 0) return null;
            return (
              <>
                <span class="gh">{board.title}</span>
                <div class="group" key={board.key}>
                  {list.map((item) => (
                    <button
                      type="button"
                      class={`li btn-li${frame?.key === item.key ? " on" : ""}`}
                      key={item.key}
                      onClick={() => {
                        framesOpen.value = false;
                        engine.current?.focusFrame(item.key);
                      }}
                    >
                      <span class="th frame">
                        <img src={renderUrl(artifact.id, item.renders.thumb)} alt="" loading="lazy" />
                      </span>
                      <div class="grow">
                        <div class="tt">{item.title ?? item.key}</div>
                      </div>
                      {item.changed && <span class="dot" title="Changed" />}
                      {openOn(item.key) > 0 && <b class="count">{openOn(item.key)}</b>}
                    </button>
                  ))}
                </div>
              </>
            );
          })}
        </Sheet>
      )}
    </div>
  );
}
