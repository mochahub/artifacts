import { signal } from "@preact/signals";

/**
 * The version a reader is on while a newer one waits for them (routes/page.tsx): swapping the page under
 * them would throw away what they're doing.
 */
export const held = signal<{ artifact: string; version: number } | null>(null);
