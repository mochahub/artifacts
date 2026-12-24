import { expect, test } from "bun:test";
import type { VersionDetail } from "@artifacts/schema";
import { frameNamed, frameRows, sectionRows } from "./compare-names.ts";

type Pages = VersionDetail["pages"];
const frame = (key: string, title: string | null) => ({ key, title, w: 390, h: 844 });
const canvas = (...frames: ReturnType<typeof frame>[]) =>
  ({ key: "mocks", title: "Mocks", kind: "canvas", frames }) as unknown as Pages[number];
const article = (...outline: [string, string][]) =>
  ({
    key: "research",
    title: "Research",
    kind: "article",
    outline: outline.map(([id, title]) => ({ id, title, level: 2 })),
  }) as unknown as Pages[number];
const none = { added: [], removed: [], changed: [] };

test("a frame goes by its title and size, from whichever version has it", () => {
  const before = [canvas(frame("old", "Old picker"))];
  const after = [canvas(frame("shoot/live-view", "Live view"), frame("bare", null))];
  expect(frameNamed("mocks/shoot/live-view", after, before)).toEqual({
    title: "Live view",
    page: "Mocks",
    w: 390,
    h: 844,
  });
  expect(frameNamed("mocks/bare", after).title).toBe("bare");
  const rows = frameRows(
    { ...none, changed: ["mocks/shoot/live-view"], removed: ["mocks/old"] },
    before,
    after,
  );
  expect(rows.map((row) => [row.title, row.word])).toEqual([
    ["Live view", "Changed"],
    ["Old picker", "Removed"],
  ]);
});

test("an article's changed paragraphs are counted under the heading over them", () => {
  const after = [article(["findings", "What we found"])];
  const rows = sectionRows(
    {
      added: ["research/findings/p4"],
      removed: [],
      changed: ["research/findings/p2", "research/findings/p3"],
    },
    after,
    after,
  );
  expect(rows.map(({ title, page, word, parts }) => [title, page, word, parts])).toEqual([
    ["What we found", "Research", "Changed", 2],
    ["What we found", "Research", "Added", 1],
  ]);
});

test("words above the first heading, and ids that name no heading, count towards the page", () => {
  const after = [article(["findings", "What we found"])];
  const rows = sectionRows(
    { ...none, changed: ["research/intro/p1", "research/b7f3", "research/c2d1"] },
    after,
    after,
  );
  expect(rows.map(({ title, parts }) => [title, parts])).toEqual([["Research", 3]]);
});

test("without either version's details the keys still say what changed", () => {
  expect(frameRows({ ...none, changed: ["mocks/live-view"] })[0]).toMatchObject({
    title: "live-view",
    page: "mocks",
  });
  expect(sectionRows({ ...none, changed: ["plan/intro/p1"] })[0]).toMatchObject({
    title: "plan",
    page: "plan",
  });
});
