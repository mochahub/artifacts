import { expect, test } from "bun:test";
import { frameBase, usable } from "./token.ts";

const now = Date.parse("2026-01-01T12:00:00Z");
const token = { base: "https://content.test/t/abc/v3/", expiresAt: "2026-01-01T14:00:00Z" };

test("a base is used again for the same artifact and version while it has time left", () => {
  const base = frameBase(token, "one/3");
  expect(base.url).toBe(token.base);
  expect(usable(base, "one/3", now)).toBe(true);
  expect(usable(base, "one/3", now + 109 * 60_000)).toBe(true);
});

test("one that has expired, or is about to, is asked for again", () => {
  const base = frameBase(token, "one/3");
  expect(usable(base, "one/3", now + 111 * 60_000)).toBe(false);
  expect(usable(base, "one/3", now + 180 * 60_000)).toBe(false);
});

test("another version's or artifact's base is never used, nor one whose time can't be read", () => {
  const base = frameBase(token, "one/3");
  expect(usable(base, "one/4", now)).toBe(false);
  expect(usable(base, "two/3", now)).toBe(false);
  expect(usable(null, "one/3", now)).toBe(false);
  expect(usable(frameBase({ ...token, expiresAt: "soon" }, "one/3"), "one/3", now)).toBe(false);
});
