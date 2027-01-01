import type { Anchor, Thread } from "@artifacts/schema";

export type DomAnchor = Extract<Anchor, { type: "dom" }>;
export type Point = { x: number; y: number };
export type Placement = Point & { moved?: boolean };

export function PrototypePins({
  threads,
  positions,
  openId,
  draft,
  onOpen,
}: {
  threads: Thread[];
  positions: Map<string, Placement>;
  /** The thread whose sheet is open. */
  openId: string | null;
  draft?: Point;
  onOpen(thread: Thread): void;
}) {
  return (
    <div class="proto-pins">
      {threads.map((thread) => {
        const point = positions.get(thread.id);
        if (!point) return null;
        return (
          <button
            key={thread.id}
            type="button"
            class={thread.id === openId ? "proto-pin active" : "proto-pin"}
            style={{ left: `${point.x}px`, top: `${point.y}px` }}
            aria-label={`Comment ${thread.n}${point.moved ? ", moved" : ""}`}
            onClick={() => onOpen(thread)}
          >
            <b>{thread.n}</b>
            {point.moved && <span>Moved</span>}
          </button>
        );
      })}
      {draft && (
        <div class="proto-pin" style={{ left: `${draft.x}px`, top: `${draft.y}px` }} aria-hidden="true">
          <b>+</b>
        </div>
      )}
    </div>
  );
}
