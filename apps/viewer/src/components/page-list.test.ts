import { expect, test } from "bun:test";
import { listsPages } from "./page-list.ts";

const pages = (...kinds: ("prototype" | "article" | "canvas" | "deck" | "gallery")[]) =>
  kinds.map((kind) => ({ kind }));

test("an artifact made only of free-form pages links them itself, so More lists none", () => {
  expect(listsPages(pages("prototype", "prototype", "prototype"))).toBe(false);
});

test("one page that can't hold links is enough for the list", () => {
  expect(listsPages(pages("prototype", "article"))).toBe(true);
  expect(listsPages(pages("canvas", "gallery"))).toBe(true);
});

test("a single page needs no list, whatever it is", () => {
  expect(listsPages(pages("article"))).toBe(false);
  expect(listsPages(pages("prototype"))).toBe(false);
});
