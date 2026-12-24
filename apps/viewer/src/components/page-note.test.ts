import { expect, test } from "bun:test";
import { type NoteFacts, noteFor } from "./page-note.ts";

const current: NoteFacts = { version: 3, pinned: false, latest: 3, publisher: "Claude", archivedOn: null };
const text = (facts: Partial<NoteFacts>, offline = false) => noteFor({ ...current, ...facts }, offline)?.text;

test("the latest version, online and not archived, needs no line", () => {
  expect(noteFor(current, false)).toBeNull();
  // An address that names the latest version is still the latest version.
  expect(noteFor({ ...current, pinned: true }, false)).toBeNull();
});

test("an older version in the address says so and opens the latest; one held back offers Refresh", () => {
  expect(noteFor({ ...current, version: 1, pinned: true }, false)).toEqual({
    text: "You're reading v1. The latest is v3.",
    action: "open",
  });
  expect(noteFor({ ...current, version: 2 }, false)).toEqual({
    text: "Claude published v3.",
    aside: "You're reading v2.",
    action: "refresh",
  });
});

test("one line at a time: which version it is comes before the network, and that before archived", () => {
  const archivedOn = "Dec 3";
  expect(text({ version: 1, pinned: true, archivedOn })).toStartWith("You're reading v1.");
  expect(text({ archivedOn }, true)).toBe("You're offline. This is v3, as last loaded.");
  expect(text({ archivedOn })).toBe("Archived on Dec 3. Comments are closed.");
});

test("offline, no line offers what would need the network", () => {
  expect(noteFor({ ...current, version: 1, pinned: true }, true)).toEqual({
    text: "You're reading v1. You're offline.",
  });
  expect(noteFor({ ...current, version: 2 }, true)).toEqual({
    text: "Claude published v3. You're offline.",
  });
  expect(noteFor(null, true)).toEqual({ text: "You're offline." });
  expect(noteFor(null, false)).toBeNull();
});
