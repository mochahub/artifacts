import { expect, test } from "bun:test";
import { unsentKey } from "@artifacts/doc/client";
import { forgetEdits } from "./forget.ts";
import { personStore, staleUnsent, type UnsentStore } from "./provider.ts";

function memoryStore(): UnsentStore & { data: Map<string, Uint8Array[]> } {
  const data = new Map<string, Uint8Array[]>();
  return {
    data,
    get: async (key) => data.get(key) ?? [],
    set: async (key, updates) => {
      if (updates.length) data.set(key, updates);
      else data.delete(key);
    },
    keys: async (prefix) => [...data.keys()].filter((key) => key.startsWith(prefix)),
  };
}

const update = new Uint8Array([1, 2, 3]);
const key = unsentKey("art", 1);

test("unsent changes are kept for the person who wrote them", async () => {
  const base = memoryStore();
  await personStore("person-a", base).set(key, [update]);
  expect(await personStore("person-b", base).get(key)).toEqual([]);
  expect(await personStore("person-b", base).keys("edit:")).toEqual([]);
  expect(await personStore("person-a", base).get(key)).toEqual([update]);
  expect(await personStore("person-a", base).keys("edit:art:")).toEqual([key]);
});

test("changes from an earlier epoch are found only for their own person", async () => {
  const base = memoryStore();
  await personStore("person-a", base).set(unsentKey("art", 0), [update]);
  expect(await staleUnsent("art", 1, personStore("person-b", base))).toEqual([]);
  expect(await staleUnsent("art", 1, personStore("person-a", base))).toEqual([
    { epoch: 0, updates: [update] },
  ]);
});

test("signing out forgets every person's unsent changes and older unkeyed ones", async () => {
  const base = memoryStore();
  await personStore("person-a", base).set(key, [update]);
  await personStore("person-b", base).set(unsentKey("other", 2), [update]);
  await base.set(key, [update]);
  await base.set("something-else", [update]);
  await forgetEdits(base);
  expect([...base.data.keys()]).toEqual(["something-else"]);
});
