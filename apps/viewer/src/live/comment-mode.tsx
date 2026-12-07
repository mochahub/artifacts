import { Anchor, type Thread } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import type { Line, Lines } from "../review/selection.ts";
import type { AnchorMessage } from "./bridge.ts";
import type { DomAnchor, Placement, Point } from "./pins.tsx";

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const replyTimeout = 750;

/** Text selected in the frame: its lines in the window, and the point in the frame to anchor it to. */
export type FrameSelection = Lines & { at: Point; exact: string };

const isLine = (value: unknown): value is Line => {
  const line = value as Partial<Line> | null;
  return !!line && finite(line.left) && finite(line.top) && finite(line.width) && finite(line.height);
};

/** Reads `anchor.select`. `frame` is where the frame sits in the window. */
export function frameSelection(
  { first, last, exact }: AnchorMessage,
  frame: { left: number; top: number; height: number },
): FrameSelection | null {
  if (!isLine(first) || !isLine(last) || typeof exact !== "string" || !exact.trim()) return null;
  const place = ({ left, top, width, height }: Line) => ({
    left: left + frame.left,
    top: top + frame.top,
    width,
    height,
  });
  // The frame can only name what's on its screen: the first line, else the last, else the middle.
  const middle = (line: Line) => line.top + line.height / 2;
  const seen = (line: Line) => middle(line) >= 0 && middle(line) < frame.height;
  const line = seen(first) ? first : seen(last) ? last : null;
  return {
    first: place(first),
    last: place(last),
    exact: exact.slice(0, 500),
    at: line
      ? { x: line.left + line.width / 2, y: middle(line) }
      : { x: first.left + first.width / 2, y: frame.height / 2 },
  };
}

export function usePrototypeAnchors(
  threads: { id: Thread["id"]; anchor: DomAnchor }[],
  onPick: (anchor: DomAnchor | null, point?: Point) => void,
) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const request = useRef(0);
  const pending = useRef<{ id: number; threads: typeof threads; probe: boolean } | null>(null);
  const pick = useRef<{ id: number; point: Point; timer: number; exact?: string } | null>(null);
  const available = useSignal(false);
  const picking = useSignal(false);
  const selected = useSignal<FrameSelection | null>(null);
  const positions = useSignal(new Map<string, Placement>());

  function locate() {
    const target = frame.current?.contentWindow;
    if (!target) return;
    const id = ++request.current;
    const probe = !available.value;
    pending.current = { id, threads, probe };
    target.postMessage(
      {
        artifacts: 1,
        kind: "anchor.locate",
        id,
        anchors: probe ? [] : threads.map(({ anchor }) => ({ type: anchor.type, path: anchor.path })),
      },
      "*",
    );
  }

  function cancel() {
    window.clearTimeout(pick.current?.timer);
    pick.current = null;
    picking.value = false;
  }

  function finish(anchor: DomAnchor | null) {
    const point = pick.current?.point;
    const exact = pick.current?.exact;
    cancel();
    // The frame quotes what is selected when it answers; this is what was selected when Comment showed.
    onPick(
      anchor && exact && !anchor.quote ? { ...anchor, quote: { exact, prefix: "", suffix: "" } } : anchor,
      point,
    );
  }

  function ask(point: Point, exact?: string) {
    const target = frame.current?.contentWindow;
    if (!target || pick.current) return;
    const id = ++request.current;
    pick.current = {
      id,
      point,
      exact,
      timer: window.setTimeout(() => {
        available.value = false;
        positions.value = new Map();
        finish(null);
      }, replyTimeout),
    };
    target.postMessage({ artifacts: 1, kind: "anchor.pick", id, at: point }, "*");
  }

  useEffect(() => {
    locate();
  }, [threads]);
  useEffect(() => () => window.clearTimeout(pick.current?.timer), []);
  useEffect(() => {
    if (!picking.value) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking.value]);

  return {
    picking: picking.value,
    positions: positions.value,
    /** Text selected in the frame, once the mouse is up. */
    selected: selected.value,
    cancel,
    start() {
      if (available.value) picking.value = true;
      else onPick(null);
    },
    at(point: Point) {
      if (picking.value) ask(point);
    },
    /** Comment on the selected text: anchored where it starts, quoting it. */
    commentOnSelection() {
      const current = selected.value;
      if (!current) return;
      selected.value = null;
      picking.value = false;
      ask(current.at, current.exact);
    },
    onFrameLoad(iframe: HTMLIFrameElement) {
      frame.current = iframe;
      available.value = false;
      selected.value = null;
      positions.value = new Map();
      if (picking.value) finish(null);
      locate();
    },
    onAnchor(data: AnchorMessage) {
      if (data.kind === "anchor.select") {
        selected.value = frameSelection(
          data,
          frame.current?.getBoundingClientRect() ?? { left: 0, top: 0, height: innerHeight },
        );
        return;
      }
      if (data.kind === "anchor.layout") locate();
      if (data.kind === "anchor.pick" && pick.current && data.id === pick.current.id) {
        const result = Anchor.safeParse(data.anchor);
        finish(result.success && result.data.type === "dom" ? result.data : null);
      }
      const batch = pending.current;
      const { rects, scrollTop, scrollHeight } = data;
      if (
        data.kind !== "anchor.locate" ||
        !batch ||
        data.id !== batch.id ||
        batch.threads !== threads ||
        !Array.isArray(rects) ||
        rects.length !== (batch.probe ? 0 : threads.length) ||
        !finite(scrollTop) ||
        !finite(scrollHeight)
      )
        return;
      pending.current = null;
      available.value = true;
      if (batch.probe) {
        if (threads.length) locate();
        return;
      }
      const next = new Map<string, Placement>();
      for (const [index, { id, anchor }] of threads.entries()) {
        const rect = rects[index] as Partial<DOMRect> | null;
        if (rect && finite(rect.left) && finite(rect.top) && finite(rect.width) && finite(rect.height)) {
          next.set(id, { x: rect.left + rect.width * anchor.x, y: rect.top + rect.height * anchor.y });
        } else if (rect === null) {
          const top = (anchor.scroll ?? 0) * scrollHeight - scrollTop;
          next.set(id, { x: 32, y: top + window.innerHeight / 2, moved: true });
        }
      }
      positions.value = next;
    },
  };
}

export function CommentMode({ at, cancel }: { at(point: Point): void; cancel(): void }) {
  const surface = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    surface.current?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      <button
        ref={surface}
        type="button"
        class="proto-pick"
        aria-label="Place comment pin"
        onClick={(event) => {
          const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
          at(
            event.detail === 0
              ? { x: width / 2, y: height / 2 }
              : { x: event.clientX - left, y: event.clientY - top },
          );
        }}
      />
      <div class="proto-hint">
        <span role="status">Tap where your comment goes</span>
        <button type="button" class="btn soft fit" onClick={cancel}>
          Cancel
        </button>
      </div>
    </>
  );
}
