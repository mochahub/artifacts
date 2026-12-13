import type { ContentToken } from "@artifacts/schema";

/** Where a version's files load from (08), and until when a page opened there still has time to be read. */
export type FrameBase = { url: string; of: string; until: number };

/**
 * A page goes on loading its pictures and files after it opens, so a base about to expire isn't given to
 * another page.
 */
const SPARE_MS = 10 * 60_000;

/** `of` names the artifact and version the token was asked for. */
export const frameBase = ({ base, expiresAt }: ContentToken, of: string): FrameBase => ({
  url: base,
  of,
  until: Date.parse(expiresAt) - SPARE_MS,
});

/** Whether the next page can open under this base, without asking for another token. */
export const usable = (base: FrameBase | null, of: string, now: number): base is FrameBase =>
  base !== null && base.of === of && now < base.until;
