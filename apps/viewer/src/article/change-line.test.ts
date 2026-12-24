import { expect, test } from "bun:test";
import { changeLine } from "./change-line.ts";

const line = (facts: Partial<Parameters<typeof changeLine>[0]>) =>
  changeLine({ version: 2, previous: 1, expected: true, found: null, asked: false, ...facts });

test("a page that changed has its line before the count is known, and keeps it", () => {
  expect(line({})).toBe("Changed since v1.");
  expect(line({ found: 3 })).toBe("Changed in 3 places since v1.");
  expect(line({ found: 1 })).toBe("Changed in 1 place since v1.");
  expect(line({ found: "new" })).toBe("This page is new in v2.");
  expect(line({ found: 0 })).toBe("Nothing on this page changed since v1.");
});

test("a page that didn't change says nothing until asked", () => {
  expect(line({ expected: false })).toBeNull();
  expect(line({ expected: false, found: 0 })).toBeNull();
  expect(line({ expected: false, found: 0, asked: true })).toBe("Nothing on this page changed since v1.");
  // A version that only removed something can't say so up front.
  expect(line({ expected: false, found: 1 })).toBe("Changed in 1 place since v1.");
});

test("a first version has nothing to compare", () => {
  expect(line({ previous: null })).toBeNull();
  expect(line({ previous: null, asked: true })).toBe("This is the first version.");
});
