import type { Artifact, Thread } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { useLocation } from "preact-iso";
import { tapped } from "../notify.ts";
import type { Remote } from "../poll.ts";
import { CommentSheet, CommentsPanel, CommentsSheet, type Draft, ThreadSheet } from "./sheets.tsx";

type Options = {
  artifact: Artifact;
  page: string;
  version: number;
  threads: Remote<Thread[]>;
  /** The page or frame a thread sits on, under its title in the sheet. */
  where(thread: Thread): string;
  /** After a thread opens from a list or a `?c=` link, such as flying the canvas to its frame. */
  onShow?(thread: Thread, from: "list" | "link"): void;
};

/**
 * One page's review: its threads, the one open, a draft, and the sheets for them (06). The page puts
 * `sheets` in its markup and starts a draft or opens a thread with the signals.
 */
export function useReview<D extends Draft = Draft>({
  artifact,
  page,
  version,
  threads,
  where,
  onShow,
}: Options) {
  const openId = useSignal<string | null>(null);
  const listOpen = useSignal(false);
  const draft = useSignal<D | null>(null);
  const all = (threads.data.value ?? []).filter((thread) => thread.pageKey === page);
  const openThread = all.find((thread) => thread.id === openId.value) ?? null;
  const openCount = all.filter((thread) => thread.status === "open").length;
  const show = (thread: Thread) => {
    listOpen.value = false;
    openId.value = thread.id;
    onShow?.(thread, "list");
  };

  // ?c=<n> opens a thread, once for each link or tapped notification.
  const deepLinked = useRef("");
  // The address of the page on screen, which the browser's is ahead of while the next one is fetched.
  const { query } = useLocation();
  const link = `${query.c}/${tapped.value}`;
  useEffect(() => {
    const n = Number(query.c);
    if (deepLinked.current === link || !n || all.length === 0) return;
    const thread = all.find((entry) => entry.n === n);
    if (!thread) return;
    deepLinked.current = link;
    openId.value = thread.id;
    onShow?.(thread, "link");
  });

  // The wide-screen panel docks only once there is something in it; until then the page keeps its column.
  const docked = all.length > 0;
  const sheets = (
    <>
      {docked && <CommentsPanel artifact={artifact} threads={all} onOpen={show} />}
      {draft.value && (
        <CommentSheet
          artifact={artifact}
          version={version}
          draft={draft.value}
          onClose={() => {
            draft.value = null;
          }}
          onPosted={async () => {
            draft.value = null;
            await threads.refresh();
          }}
        />
      )}
      {openThread && (
        <ThreadSheet
          artifact={artifact}
          thread={openThread}
          subtitle={where(openThread)}
          threads={threads}
          onClose={() => {
            openId.value = null;
          }}
        />
      )}
      {/* One sheet at a time on the right: a thread opened some other way (a pin) takes the list's place. */}
      {listOpen.value && !openThread && (
        <CommentsSheet
          artifact={artifact}
          threads={all}
          onOpen={show}
          onClose={() => {
            listOpen.value = false;
          }}
        />
      )}
    </>
  );
  return { all, openId, openCount, draft, listOpen, sheets, docked };
}
