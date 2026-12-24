import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import type { Deps } from "../src/deps.ts";
import { createComparer } from "../src/versions/compare.ts";
import { diffRegions, MAX_HEIGHT, workHeight } from "../src/versions/regions.ts";

/** compare (03): one caller's open compares can't hold the server-wide diff queue for long. */

const frames = (prefix: string, n: number, side: string) =>
  Array.from({ length: n }, (_, i) => ({
    pageKey: "p",
    frameKey: `${prefix}${i}`,
    renders: { "1x": "", "2x": `${prefix}${i}-${side}`, "3x": "", thumb: "" },
  }));
const keys = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `p/${prefix}${i}`);

function setup() {
  const diffs: string[] = [];
  const bucket = {
    get: async (key: string) => {
      if (key.endsWith("-a")) diffs.push(key.slice(key.lastIndexOf("/") + 1, -2));
      await Bun.sleep(2);
      return undefined;
    },
  };
  const compare = createComparer({ bucket, limits: { hit: () => {} } } as unknown as Pick<
    Deps,
    "bucket" | "limits"
  >);
  const run = (prefix: string, n: number, who: string, signal?: AbortSignal) =>
    compare(keys(prefix, n), frames(prefix, n, "a"), frames(prefix, n, "b"), who, signal);
  return { diffs, run };
}

describe("compare", () => {
  test("a caller has at most two uncached compares open; others wait for at most two diffs", async () => {
    const { diffs, run } = setup();
    const one = run("one", 40, "A");
    const two = run("two", 40, "A");
    await expect(run("three", 40, "A")).rejects.toMatchObject({ code: "rate_limited" });
    await run("b", 1, "B");
    expect(diffs.indexOf("b0")).toBeLessThanOrEqual(2);
    await Promise.all([one, two]);
    // Closed, they free the caller's place.
    await run("four", 1, "A");
  });

  test("a closed request stops queuing diffs", async () => {
    const { diffs, run } = setup();
    const gone = new AbortController();
    const pending = run("gone", 40, "A", gone.signal);
    await Bun.sleep(1);
    gone.abort();
    await pending.catch(() => {});
    await Bun.sleep(20);
    expect(diffs.filter((d) => d.startsWith("gone")).length).toBeLessThanOrEqual(2);
  });

  test("work size is bounded whatever a render's shape; a long page keeps its full height", async () => {
    expect(workHeight(1, 400)).toBeLessThanOrEqual(8192);
    expect(workHeight(1, 400)).toBe(MAX_HEIGHT);
    expect(workHeight(786, 12_282)).toBe(5000);
    const strip = (shade: number) =>
      sharp({ create: { width: 1, height: 400, channels: 3, background: { r: shade, g: shade, b: shade } } })
        .png()
        .toBuffer();
    expect(await diffRegions(await strip(0), await strip(255))).toEqual([{ x: 0, y: 0, w: 1, h: 1 }]);
  });
});
