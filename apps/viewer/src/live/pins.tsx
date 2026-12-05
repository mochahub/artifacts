import type { Anchor, Thread } from "@artifacts/schema";

export type DomAnchor = Extract<Anchor, { type: "dom" }>;
export type Point = { x: number; y: number };
export type Placement = Point & { moved?: boolean };

export function PrototypePins({
  threads,
  positions,
  draft,
  onOpen,
}: {
  threads: Thread[];
  positions: Map<string, Placement>;
  draft?: Point;
  onOpen(thread: Thread): void;
}) {
  return (
    <div class="proto-pins">
      {threads.map((thread) => {
        const point = positions.get(thread.id);
        if (
          !point ||
          point.y < 0 ||
          point.y >= window.innerHeight ||
          point.x < 0 ||
          point.x >= window.innerWidth
        )
          return null;
        return (
          <button
            key={thread.id}
            type="button"
            class="proto-pin"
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
