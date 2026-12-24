import "./board.css";
import type { Artifact, Author, Thread } from "@artifacts/schema";
import type { BoardSnapshot, BoardState, BoardVersionView } from "@artifacts/schema/boards";
import { useSignal } from "@preact/signals";
import { Eye, List, Maximize, Pencil, PencilLine } from "lucide-preact";
import type { ComponentType } from "preact";
import { useEffect, useMemo, useRef } from "preact/hooks";
import { useLocation } from "preact-iso";
import { api } from "../api.ts";
import { CanvasEngine, type Pin } from "../canvas/engine.ts";
import { canvasCommand } from "../canvas/keys.ts";
import { BarAction, MoreButton, type PageMenu } from "../components/more-button.tsx";
import { useEvents } from "../events.ts";
import { boardUrl, renderUrl } from "../paths.ts";
import { isAhead, type Remote, recall } from "../poll.ts";
import { pinned } from "../review/pinned.ts";
import type { Draft } from "../review/sheets.tsx";
import { useCommentShortcut } from "../review/shortcut.ts";
import { useReview } from "../review/use-review.tsx";
import { me } from "../session.ts";
import { commentAnchor, threadPoint } from "./anchors.ts";
import { captureVersion } from "./capture.ts";
import type { EditorProps } from "./editor.tsx";
import { hitTest, localUV, objectBounds, objectName, sceneBounds, sceneOf, worldPose } from "./geometry.ts";
import { Outline } from "./outline.tsx";
import { type AuthorInfo, BoardLayer } from "./render.ts";

/**
 * A native board, reading (14, "Viewer"): the immutable checkpoint drawn by the lightweight renderer
 * into the canvas engine, with the Objects outline and object comment pins. The editor (tools, Yjs,
 * sync) is its own chunk, fetched only on Edit.
 */
export const assetUrl = (artifactId: string, hash: string, version?: number) =>
  `/api/artifacts/${artifactId}/board/assets/${hash}${version ? `?version=${version}` : ""}`;

export function authorLookup(authors: Author[]) {
  const byKey = new Map(authors.map((a) => [a.key, a]));
  return (key: string): AuthorInfo | null => {
    const author = byKey.get(key);
    return author
      ? {
          name: author.kind === "agent" ? (author.agent ?? author.name) : author.name,
          kind: author.kind,
          pictureUrl: author.pictureUrl,
        }
      : null;
  };
}

const emptySnapshot = (page: string): BoardSnapshot => ({
  schema: 1,
  page,
  objects: [],
  deleted: [],
  assets: [],
});

/**
 * Edit on a wiki canvas with no native checkpoint yet: the BoardState says whether it is editable, and
 * the editor chunk loads on the tap. The server seeds the draft from the page's frames on first sync.
 */
export function useBoardEdit(
  artifact: Artifact,
  pageKey: string | false,
  latest: boolean,
  onLatest?: () => void,
) {
  const state = useSignal<BoardState | null>(null);
  const editor = useSignal<ComponentType<EditorProps> | null>(null);
  const open = useSignal(false);
  const wiki = artifact.projectKind === "wiki" && !!pageKey;
  useEffect(() => {
    if (!wiki) return;
    api<BoardState>(`/api/artifacts/${artifact.id}/board`).then(
      (value) => {
        state.value = value;
      },
      () => {
        state.value = null;
      },
    );
  }, [artifact.id, wiki]);
  const board = state.value;
  if (!wiki || !board?.canEdit || !board.editable || !latest) return { key: null, editor: null };
  const Editor = editor.value;
  return {
    key: (
      <BarAction>
        <button
          type="button"
          class="btn mark"
          onClick={() =>
            import("./editor.tsx").then((module) => {
              editor.value = module.BoardEditor;
              open.value = true;
            })
          }
        >
          <Pencil />
          Edit
        </button>
      </BarAction>
    ),
    editor:
      open.value && Editor ? (
        <Editor
          artifact={artifact}
          pageKey={pageKey as string}
          state={board}
          version={board.version}
          snapshot={emptySnapshot(pageKey as string)}
          authors={[]}
          onClose={() => {
            open.value = false;
            onLatest?.();
          }}
        />
      ) : null,
  };
}

type Props = {
  artifact: Artifact;
  page: { key: string; title: string | null };
  version: number;
  latest: boolean;
  threads: Remote<Thread[]>;
  onPages(anchor: HTMLButtonElement, menu: PageMenu): void;
  onVersions?(): void;
  /** No native snapshot for this version (or no server for it yet): the frame canvas reads it as before. */
  onLegacy(): void;
  /** The reader's own edit is published: show the newest version, not one held back (routes/page.tsx). */
  onLatest?(): void;
};

export function BoardReader({
  artifact,
  page,
  version,
  latest,
  threads,
  onPages,
  onLegacy,
  onLatest,
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const engine = useRef<CanvasEngine | null>(null);
  const layer = useRef<BoardLayer | null>(null);
  // Fetched ahead when the page was opened from another, so it is drawn at once (routes/prepare.ts).
  const view = useSignal(recall<BoardVersionView>(boardUrl(artifact.id, version)) ?? null);
  const state = useSignal<BoardState | null>(null);
  const outline = useSignal(false);
  const selected = useSignal<string | null>(null);
  const eye = useSignal(false);
  const commenting = useSignal(false);
  const editor = useSignal<ComponentType<EditorProps> | null>(null);
  const editing = useSignal(false);
  const opening = useSignal(false);
  const { query } = useLocation();
  const base = `/api/artifacts/${artifact.id}`;

  useEffect(() => {
    let live = true;
    const url = boardUrl(artifact.id, version);
    const known = isAhead(url) ? recall<BoardVersionView>(url) : null;
    if (known) {
      view.value = known;
      return;
    }
    api<BoardVersionView>(url).then(
      (value) => {
        if (live) view.value = value;
      },
      () => {
        if (live) onLegacy();
      },
    );
    return () => {
      live = false;
    };
  }, [artifact.id, version]);

  const refreshState = () =>
    api<BoardState>(`${base}/board`).then(
      (value) => {
        state.value = value;
      },
      () => {
        state.value = null;
      },
    );
  const wiki = artifact.projectKind === "wiki";
  useEffect(() => {
    if (wiki) refreshState();
  }, [artifact.id, version]);
  useEvents(wiki ? artifact.id : undefined, refreshState);

  const snapshot: BoardSnapshot | null = view.value?.snapshot ?? null;
  const scene = useMemo(() => sceneOf(snapshot ?? { objects: [] }), [snapshot]);
  const author = useMemo(() => authorLookup(view.value?.authors ?? []), [view.value]);
  const sceneRef = useRef(scene);
  sceneRef.current = scene;

  useEffect(() => {
    if (editing.value || !root.current || !world.current || !overlay.current || !snapshot) return;
    const look = {
      assetUrl: (hash: string) => assetUrl(artifact.id, hash, version),
      renderUrl: (hash: string) => renderUrl(artifact.id, hash),
      author,
      eye: eye.value,
    };
    const instance = new CanvasEngine(root.current, world.current, overlay.current, [], [], {
      renderUrl: look.renderUrl,
      onTap(_frame, at) {
        const hit = hitTest(sceneRef.current, at, 6 / instance.s);
        if (commenting.value && hit) {
          const pose = worldPose(sceneRef.current, hit.id) ?? hit.pose;
          const { u, v } = localUV(pose, at);
          const cu = Math.min(1, Math.max(0, u));
          const cv = Math.min(1, Math.max(0, v));
          commenting.value = false;
          draft.value = {
            pageKey: page.key,
            anchor: commentAnchor(hit, cu, cv, version),
            where: objectName(hit),
            pin: { id: "draft", n: 0, frameKey: "", x: 0, y: 0, draft: true, world: at },
          };
          instance.showPoint(at.x, at.y, Math.max(120, (root.current?.clientHeight ?? 600) * 0.3));
          return;
        }
        selected.value = hit?.id ?? null;
      },
      onPin(pin) {
        if (!pin.draft) openId.value = pin.id;
      },
      onFocus() {},
      native: {
        bounds: () => sceneBounds(sceneRef.current),
        onView: () => {
          const box = root.current;
          if (box)
            layer.current?.detail(sceneRef.current, {
              x: instance.x,
              y: instance.y,
              s: instance.s,
              width: box.clientWidth,
              height: box.clientHeight,
            });
        },
      },
    });
    const drawn = new BoardLayer(world.current, look);
    layer.current = drawn;
    drawn.draw(scene);
    engine.current = instance;
    instance.fitAll();
    const onKey = (event: KeyboardEvent) => {
      const command = canvasCommand(event);
      if (command === "fit") instance.fitAll(true);
      if (command === "actual") instance.zoomTo(1);
    };
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("keydown", onKey);
      drawn.destroy();
      instance.destroy();
      engine.current = null;
      layer.current = null;
    };
  }, [snapshot, editing.value]);

  useEffect(() => {
    layer.current?.setLook({ eye: eye.value });
    layer.current?.draw(scene);
  }, [eye.value]);

  useEffect(() => {
    root.current?.classList.toggle("commenting", commenting.value);
  }, [commenting.value]);

  const review = useReview<Draft & { pin: Pin }>({
    artifact,
    page: page.key,
    version,
    threads,
    where: (thread) => {
      const object = threadPoint(scene, thread)?.object;
      return object ? objectName(object) : (page.title ?? page.key);
    },
    onShow(thread) {
      const object = threadPoint(scene, thread)?.object;
      if (object && thread.anchorState !== "orphaned") engine.current?.focusRect(objectBounds(scene, object));
    },
  });
  const { all, draft, openId, listOpen } = review;

  // Pins follow their object: placed from its pose in this checkpoint, never from a picture.
  const pins: Pin[] = all.flatMap((thread) => {
    const point = pinned(thread, openId.value) ? threadPoint(scene, thread) : null;
    if (!point) return [];
    const { object, at, u, v } = point;
    return [
      {
        id: thread.id,
        n: thread.n,
        frameKey: "",
        x: u,
        y: v,
        world: at,
        label: objectName(object),
        done: thread.status === "resolved",
        active: thread.id === openId.value,
      },
    ];
  });
  useEffect(() => {
    engine.current?.setPins(draft.value ? [...pins, draft.value.pin] : pins);
  });

  const board = state.value;
  const canEdit = !!board?.canEdit && board.editable && latest;
  const canAsk = !!board?.editable && !board.canEdit && latest && !!me.value && artifact.permissions.comment;
  const canComment = artifact.permissions.comment && latest;
  useCommentShortcut({
    enabled: canComment && !draft.value && !editing.value,
    active: commenting.value,
    onStart() {
      commenting.value = true;
    },
    onCancel() {
      commenting.value = false;
    },
  });

  const captureKey = JSON.stringify([
    artifact.id,
    version,
    view.value?.hash,
    (threads.data.value ?? [])
      .filter((thread) => thread.pageKey === page.key && thread.status === "open")
      .map((thread) => [thread.n, thread.anchor, thread.anchorState]),
  ]);
  useEffect(() => {
    if (!board?.canEdit || !view.value || editing.value) return;
    let live = true;
    captureVersion(
      artifact.id,
      version,
      {
        asset: (hash) => assetUrl(artifact.id, hash, version),
        render: (hash) => renderUrl(artifact.id, hash),
      },
      view.value.renders,
    ).then(
      async () => {
        if (!live) return;
        threads.refresh();
        const value = await api<BoardVersionView>(boardUrl(artifact.id, version)).catch(() => null);
        if (live && value) view.value = value;
      },
      () => {},
    ); // Derived pictures are best effort; immutable JSON remains readable.
    return () => {
      live = false;
    };
  }, [captureKey, board?.canEdit, editing.value]);

  const startEdit = () => {
    if (editor.value) {
      editing.value = true;
      return;
    }
    opening.value = true;
    import("./editor.tsx").then(
      (module) => {
        editor.value = module.BoardEditor;
        editing.value = true;
        opening.value = false;
      },
      () => {
        opening.value = false;
      },
    );
  };
  useEffect(() => {
    if (canEdit && query.edit === "1" && !editing.value) startEdit();
  }, [canEdit]);

  const Editor = editor.value;
  if (editing.value && Editor && board && view.value)
    return (
      <Editor
        artifact={artifact}
        pageKey={page.key}
        state={board}
        version={version}
        snapshot={view.value.snapshot}
        authors={view.value.authors}
        onClose={() => {
          editing.value = false;
          onLatest?.();
          refreshState();
          api<BoardVersionView>(boardUrl(artifact.id, version)).then(
            (value) => {
              view.value = value;
            },
            () => {},
          );
        }}
      />
    );

  const agents = (view.value?.authors ?? []).filter((a) => a.kind === "agent");
  return (
    <div class={review.docked ? "on-canvas on-board has-panel" : "on-canvas on-board"}>
      <div
        class="cv board"
        ref={root}
        role="application"
        aria-label={`${page.title ?? page.key} board`}
        aria-describedby="board-keys"
      >
        <div class="world" ref={world} />
        <div class="overlay" ref={overlay} />
      </div>
      <p id="board-keys" class="sr">
        Drag or use two fingers to move around. 0 fits the board, 1 shows it at actual size. The Objects list
        has everything on this board.
      </p>
      {!draft.value && !commenting.value && (
        <MoreButton
          title={`${page.title ?? artifact.title}, v${version}${agents.length ? `, drawn with ${agents.map((a) => a.agent ?? a.name).join(", ")}` : ""}`}
          open={review.openCount}
          onClick={(anchor) =>
            onPages(anchor, {
              tools: [
                { label: "Fit", Icon: Maximize, onClick: () => engine.current?.fitAll(true) },
                {
                  label: "Objects",
                  Icon: List,
                  onClick: () => {
                    outline.value = true;
                  },
                },
                {
                  label: "Show who made each object",
                  Icon: Eye,
                  pressed: eye.value,
                  onClick: () => {
                    eye.value = !eye.value;
                  },
                },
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
      {canAsk && (
        <div class="board-line" role="note">
          <Eye />
          <span>You can read and comment. Editing this board is for people with Can edit.</span>
        </div>
      )}
      {!draft.value && !commenting.value && (canEdit || canAsk) && (
        <BarAction>
          {canEdit ? (
            <button type="button" class="btn mark" onClick={startEdit} disabled={opening.value}>
              <Pencil />
              {opening.value ? "Opening" : "Edit"}
            </button>
          ) : canAsk ? (
            <button
              type="button"
              class="btn soft"
              aria-label="Ask to edit"
              onClick={() => {
                draft.value = {
                  pageKey: page.key,
                  anchor: null,
                  where: page.title ?? page.key,
                  pin: { id: "draft", n: 0, frameKey: "", x: 0, y: 0, draft: true },
                };
              }}
            >
              <PencilLine />
              <span class="bar-word">Ask to edit</span>
            </button>
          ) : null}
        </BarAction>
      )}
      {commenting.value && (
        <div class="pick-hint">
          Tap an object to comment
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
      {outline.value && (
        <Outline
          scene={scene}
          author={author}
          selected={selected.value}
          onPick={(id) => {
            outline.value = false;
            selected.value = id;
            const object = scene.objects.get(id);
            if (object) engine.current?.focusRect(objectBounds(scene, object));
          }}
          onClose={() => {
            outline.value = false;
          }}
        />
      )}
    </div>
  );
}
