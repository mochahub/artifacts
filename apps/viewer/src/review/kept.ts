import { effect, type Signal, signal } from "@preact/signals";
import { useMemo } from "preact/hooks";
import { me } from "../session.ts";
import { forgetStored, readStored, writeStored } from "../storage.ts";

/** Everything here starts with this, so signing out can forget it (editing/forget.ts). */
export const KEPT = "artifacts.comment.";

/** With who is writing in it: a session can end by itself, and the next person here isn't the same one. */
export const keptKey = (place: string) => `${KEPT}${me.peek()?.id ?? "guest"}.${place}`;

/** Text on its way into a box: kept as it is typed, and gone once the box is empty. */
export function keptText(key: string): { text: Signal<string>; stop(): void } {
  const text = signal(readStored(key) ?? "");
  const stop = effect(() => {
    if (text.value.trim()) writeStored(key, text.value);
    else forgetStored(key);
  });
  return { text, stop };
}

/**
 * A comment or reply being written, kept on this device until it is posted or cleared: closing the box,
 * another page or a reload doesn't lose it. `place` is what it is about, such as the page.
 */
export function useKeptText(place: string): Signal<string> {
  // Not stopped with the box: a post can answer after its box was closed, and what it posted goes then too.
  return useMemo(() => keptText(keptKey(place)).text, [place]);
}
