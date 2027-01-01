import { Anchor, type Thread } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { useDesktop } from "../components/desktop.ts";
import type { AnchorMessage } from "./bridge.ts";
import { type FrameSelection, frameSelection, inFrame } from "./frame-selection.ts";
import type { DomAnchor, Placement, Point } from "./pins.tsx";

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const replyTimeout = 750;

export function usePrototypeAnchors(
  threads: { id: Thread["id"]; anchor: DomAnchor }[],
  onPick: (anchor: DomAnchor | null, point?: Point) => void,
) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const request = useRef(0);
  const pending = useRef<{ id: number; threads: typeof threads; probe: boolean } | null>(null);
  const pick = useRef<{ id: number; point: Point; timer: number; exact?: string } | null>(null);
  const desktop = useDesktop();
  /** A comment's place to bring into view, kept until the page can answer. */
  const wanted = useRef<DomAnchor | null>(null);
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

  function reveal() {
    const target = frame.current?.contentWindow;
    if (!target || !available.value || !wanted.current) return;
    const { type, path, x, y, scroll } = wanted.current;
    wanted.current = null;
    // On a phone the thread's sheet covers the lower half.
    const view = desktop ? 1 : 0.5;
    target.postMessage(
      { artifacts: 1, kind: "anchor.show", anchor: { type, path, x, y, scroll }, view },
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
    /** Scrolls the page to a comment's place, now or once the page has loaded. */
    show(anchor: DomAnchor) {
      wanted.current = anchor;
      reveal();
    },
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
      // Until this page has loaded, what the frame says is about the page before it.
      if (!frame.current) return;
      if (data.kind === "anchor.select") {
        selected.value = frameSelection(data, frame.current.getBoundingClientRect());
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
      reveal();
      if (batch.probe) {
        if (threads.length) locate();
        return;
      }
      const next = new Map<string, Placement>();
      // Pins lie over the frame, so they share its coordinates. One scrolled out of it isn't placed.
      const { clientWidth: width, clientHeight: height } = frame.current;
      const place = (id: string, at: Placement) => {
        if (inFrame(at, { width, height })) next.set(id, at);
      };
      for (const [index, { id, anchor }] of threads.entries()) {
        const rect = rects[index] as Partial<DOMRect> | null;
        if (rect && finite(rect.left) && finite(rect.top) && finite(rect.width) && finite(rect.height)) {
          place(id, { x: rect.left + rect.width * anchor.x, y: rect.top + rect.height * anchor.y });
        } else if (rect === null) {
          const top = (anchor.scroll ?? 0) * scrollHeight - scrollTop;
          place(id, { x: 32, y: top + height / 2, moved: true });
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
