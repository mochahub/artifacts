import { signal } from "@preact/signals";

/** A phone between two networks is offline for a moment: that isn't worth a line, or the room one takes. */
const SETTLE_MS = 2_000;

/**
 * No network, as the device says it. A failed poll can't tell: offline, the service worker answers it
 * with what it kept.
 */
export const offline = signal(typeof navigator !== "undefined" && navigator.onLine === false);

if (typeof window !== "undefined") {
  let timer: ReturnType<typeof setTimeout> | undefined;
  addEventListener("offline", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      offline.value = !navigator.onLine;
    }, SETTLE_MS);
  });
  addEventListener("online", () => {
    clearTimeout(timer);
    offline.value = false;
  });
}
