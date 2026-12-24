import { expect, test } from "bun:test";
import { BlobCache } from "../src/content/blob-cache.ts";

test("a file that several requests bring at once counts once", () => {
  const cache = new BlobCache(64);
  for (let i = 0; i < 7; i++) cache.set("a", new Uint8Array(10));
  cache.set("b", new Uint8Array(10));
  expect(cache.get("a")).toHaveLength(10);
  expect(cache.get("b")).toHaveLength(10);
});

test("the least recently used files go first, and one over the limit is never kept", () => {
  const cache = new BlobCache(30);
  for (const hash of ["a", "b", "c"]) cache.set(hash, new Uint8Array(10));
  cache.get("a");
  cache.set("d", new Uint8Array(10));
  cache.set("big", new Uint8Array(31));
  expect(["a", "b", "c", "d", "big"].filter((hash) => cache.get(hash))).toEqual(["a", "c", "d"]);
});
