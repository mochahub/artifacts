import type { Renders } from "@artifacts/schema";
import { MINUTE_MS } from "@artifacts/schema";
import type { Deps } from "../deps.ts";
import { ApiError } from "../http/errors.ts";
import { blobKey } from "../layout.ts";
import { keyOf } from "./diff.ts";
import { diffRegions, type Region } from "./regions.ts";

const MAX_CACHED_REGIONS = 2000;
const MAX_FRAMES_DIFFED = 40;
const COMPARES_PER_MINUTE = 30;
/** Uncached compares one caller may have open, so others wait for only a few diffs. */
const OPEN_COMPARES = 2;

type Frame = { pageKey: string; frameKey: string; renders: Renders };
export type ChangedRegions = Record<string, { before: string; after: string; regions: Region[] }>;

/**
 * Where changed frames differ, for compare (03). One render pair never changes its answer, so it's worked
 * out once per server, and each diff holds two renders in memory, so only one runs at a time.
 */
export function createComparer(deps: Pick<Deps, "bucket" | "limits">) {
  const cache = new Map<string, Region[]>();
  const open = new Map<string, number>();
  let diffing: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(work: () => Promise<T>) => {
    const run = diffing.then(work, work);
    diffing = run.catch(() => {});
    return run;
  };

  async function regionsOf(a: string, b: string) {
    const [first, second] = await Promise.all([deps.bucket.get(blobKey(a)), deps.bucket.get(blobKey(b))]);
    if (!first || !second) return undefined;
    // A render the image library can't read still counts as changed: it just has no boxes.
    return diffRegions(first.body, second.body).catch(() => [] as Region[]);
  }

  /** Per changed frame, the first 40: the two @2x renders, and where they differ. `who` pays for new diffs. */
  return async function changedRegions(
    keys: string[],
    before: Frame[],
    after: Frame[],
    who: string,
    signal?: AbortSignal,
  ) {
    const rendersOf = (rows: Frame[], key: string) =>
      rows.find((row) => keyOf(row.pageKey, row.frameKey) === key)?.renders;
    const result: ChangedRegions = {};
    let counted = false;
    try {
      for (const key of keys.slice(0, MAX_FRAMES_DIFFED)) {
        // The client has gone: queue no more of its diffs.
        if (signal?.aborted) break;
        const a = rendersOf(before, key)?.["2x"];
        const b = rendersOf(after, key)?.["2x"];
        if (!a || !b) continue;
        let regions = cache.get(`${a}:${b}`);
        if (!regions) {
          if (!counted) {
            if ((open.get(who) ?? 0) >= OPEN_COMPARES)
              throw new ApiError("rate_limited", "Too many compares at once. Try again in a moment.");
            deps.limits.hit(`compare:${who}`, COMPARES_PER_MINUTE, MINUTE_MS);
            open.set(who, (open.get(who) ?? 0) + 1);
            counted = true;
          }
          regions = await oneAtATime(async () => (signal?.aborted ? undefined : regionsOf(a, b)));
          if (!regions) continue;
          if (cache.size >= MAX_CACHED_REGIONS) cache.clear();
          cache.set(`${a}:${b}`, regions);
        }
        result[key] = { before: a, after: b, regions };
      }
      return result;
    } finally {
      if (counted) {
        const left = (open.get(who) ?? 1) - 1;
        if (left > 0) open.set(who, left);
        else open.delete(who);
      }
    }
  };
}
