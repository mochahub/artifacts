import type { ContentToken } from "@artifacts/schema";
import { effect } from "@preact/signals";
import { post } from "../api.ts";
import { identityEpoch } from "../session.ts";
import { type FrameBase, frameBase, usable } from "./token.ts";

/** The address the frame on screen loads under, or the one asked for ahead of the next. */
let last: FrameBase | null = null;
// It was given to one person: the next to sign in here asks for their own.
effect(() => {
  void identityEpoch.value;
  last = null;
});

export const baseFor = (artifactId: string, version: number) => {
  const of = `${artifactId}/${version}`;
  return usable(last, of, Date.now()) ? last : null;
};

export async function askBase(artifactId: string, version: number) {
  const epoch = identityEpoch.peek();
  const token = await post<ContentToken>(`/api/artifacts/${artifactId}/content-token`, { version });
  const base = frameBase(token, `${artifactId}/${version}`);
  if (epoch === identityEpoch.peek()) last = base;
  return base;
}

/** Forgotten with the frame that used it: the next visit asks again, as the next person would. */
export const dropBase = (base: FrameBase | null) => {
  if (last === base) last = null;
};

/** Asks before the frame is there. Null when there is nothing to wait for. */
export const warmFrame = (artifactId: string, version: number) =>
  baseFor(artifactId, version) ? null : askBase(artifactId, version).catch(() => null);
