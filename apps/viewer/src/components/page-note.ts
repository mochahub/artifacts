import { signal } from "@preact/signals";

/** The place under the bar for the one line a reader must know, while there is a bar (artifact-shell.tsx). */
export const noteSlot = signal<HTMLElement | null>(null);

export type PageNote = {
  text: string;
  /** Said as well where there is room for it: a publisher's name can fill a phone's line by itself. */
  aside?: string;
  action?: "open" | "refresh";
};

export type NoteFacts = {
  /** The version on screen, and whether the address names it. */
  version: number;
  pinned: boolean;
  latest: number;
  /** Who made the latest version. */
  publisher: string;
  archivedOn: string | null;
};

/**
 * One line at a time, the one that matters most to what is being read: an older version, a newer one
 * waiting, no network, archived. Which version is on screen always comes first, because nothing on the
 * page says it. Offline it says so too, and offers nothing that would need the network.
 */
export function noteFor(facts: NoteFacts | null, offline: boolean): PageNote | null {
  if (!facts) return offline ? { text: "You're offline." } : null;
  const { version, pinned, latest, publisher, archivedOn } = facts;
  if (latest > version) {
    if (pinned)
      return offline
        ? { text: `You're reading v${version}. You're offline.` }
        : { text: `You're reading v${version}. The latest is v${latest}.`, action: "open" };
    const out = `${publisher} published v${latest}.`;
    return offline
      ? { text: `${out} You're offline.` }
      : { text: out, aside: `You're reading v${version}.`, action: "refresh" };
  }
  if (offline) return { text: `You're offline. This is v${version}, as last loaded.` };
  return archivedOn ? { text: `Archived on ${archivedOn}. Comments are closed.` } : null;
}
