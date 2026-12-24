import { KEPT } from "../review/kept.ts";
import type { UnsentStore } from "./provider.ts";

/**
 * At sign-out: what writing kept on this device goes, so the next person on a shared device can't read
 * it. That is the unsent drafts in IndexedDB (cleared through the provider's own helpers, fetched only
 * now), the author keys remembered per page, and comments never posted.
 */
export async function forgetDrafts() {
  for (const key of Object.keys(localStorage))
    if (key.startsWith("artifacts.edit.") || key.startsWith(KEPT)) localStorage.removeItem(key);
  if (typeof indexedDB === "undefined") return;
  const { indexedDbStore } = await import("./provider.ts");
  await forgetEdits(indexedDbStore);
}

/** Every person's unsent changes, and older ones kept before they were keyed by person. */
export async function forgetEdits(store: UnsentStore) {
  const keys = (await store.keys("")).filter((key) => /^(?:[^/]+\/)?edit:/.test(key));
  await Promise.all(keys.map((key) => store.set(key, [])));
}
