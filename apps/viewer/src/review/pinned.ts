import type { Thread } from "@artifacts/schema";

/**
 * Whether a thread keeps its pin on the page. Resolved threads live in the comments list only,
 * except the one open from that list, so its pin shows where it was left.
 */
export const pinned = (thread: Thread, openId: string | null) =>
  thread.status !== "resolved" || thread.id === openId;
