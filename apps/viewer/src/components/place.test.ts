import { expect, test } from "bun:test";
import { placeOf, samePlace } from "./place.ts";

const at = (address: string) => {
  const url = new URL(address, "http://viewer.test");
  return placeOf(url.pathname, Object.fromEntries(url.searchParams));
};

test("an artifact's addresses name its page and version", () => {
  const ref = { project: "demo", slug: "plan" };
  expect(at("/demo/plan")).toEqual({ ...ref, page: null, pinned: null });
  expect(at("/demo/plan/notes?c=2")).toEqual({ ...ref, page: "notes", pinned: null });
  expect(at("/demo/plan/v/3")).toEqual({ ...ref, page: null, pinned: 3 });
  expect(at("/demo/plan/v/3/notes")).toEqual({ ...ref, page: "notes", pinned: 3 });
  expect(at("/demo/plan/notes?v=2")).toEqual({ ...ref, page: "notes", pinned: 2 });
  // As the router has it: a page may be called v.
  expect(at("/demo/plan/v")).toEqual({ ...ref, page: "v", pinned: null });
});

test("every other screen names none", () => {
  for (const address of [
    "/",
    "/demo",
    "/settings/profile",
    "/wikis/handbook/inbox",
    "/s/token",
    "/join/token",
    "/demo/plan/compare?from=1&to=2",
    "/demo/plan/a/b/c",
    "/demo/%E0%A4%A",
  ])
    expect(at(address)).toBeNull();
});

test("a comment in the address is the same place, another version is not", () => {
  expect(samePlace(at("/demo/plan/notes"), at("/demo/plan/notes?c=2"))).toBe(true);
  expect(samePlace(at("/demo/plan/notes"), at("/demo/plan/v/1/notes"))).toBe(false);
  expect(samePlace(null, null)).toBe(false);
});
