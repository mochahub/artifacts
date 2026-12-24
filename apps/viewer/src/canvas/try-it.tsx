import type { Artifact, CanvasFrame, DataScope, VersionPage } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { createPortal } from "preact/compat";
import { useEffect } from "preact/hooks";
import { LiveFrame, SavedNotice } from "../live/frame.tsx";
import type { CanvasEngine } from "./engine.ts";

export type TryItProps = {
  artifact: Artifact;
  frame: CanvasFrame;
  version: number;
  engine: CanvasEngine | null;
  page: string;
  /** Every page of this version, and the version when the address pins one: the frame's links use both. */
  pages?: readonly VersionPage[];
  pinned?: number | null;
  onClose(): void;
};

/** Lays the live page over the frame's picture, and puts the picture back on Done (08). */
export function TryIt({ artifact, frame, version, engine, page, pages, pinned }: TryItProps) {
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
