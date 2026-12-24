import { describe, expect, test } from "bun:test";
import {
  downloadHref,
  type LinkAction,
  type LinkContext,
  pressedThere,
  pressFor,
  resolveLink,
} from "./links.ts";

const base = "https://content.test/t/tok/v7/";
const context: LinkContext = {
  base,
  origin: "https://docs.test",
  current: "film",
  pages: [
    { key: "film", path: "film.html" },
    { key: "process", path: "process.html" },
    { key: "extras", path: "extras/behind the scenes.html" },
    { key: "stills", path: null },
  ],
};
const follow = (href: string) => resolveLink(href, context);

describe("a link to one of the artifact's own files", () => {
  test("opens the page that file is, and keeps the place on it the link names", () => {
    expect(follow(`${base}process.html`)).toEqual({ kind: "page", key: "process", hash: "" });
    expect(follow(`${base}process.html?x=1#cast`)).toEqual({ kind: "page", key: "process", hash: "#cast" });
    expect(follow(`${base}extras/behind%20the%20scenes.html`)).toEqual({
      kind: "page",
      key: "extras",
      hash: "",
    });
  });

  test("opens a page with no file of its own by its id", () => {
    expect(follow(`${base}stills`)).toEqual({ kind: "page", key: "stills", hash: "" });
  });

  test("is the frame's own when it is the page already shown, or no page at all", () => {
    expect(follow(`${base}film.html`)).toEqual({ kind: "frame", href: `${base}film.html` });
    expect(follow(`${base}notes/appendix.html`)).toEqual({
      kind: "frame",
      href: `${base}notes/appendix.html`,
    });
    // By its id there is no such file to load: the frame gets the file the page is.
    expect(follow(`${base}film#cast`)).toEqual({ kind: "frame", href: `${base}film.html#cast` });
    expect(resolveLink(`${base}extras`, { ...context, current: "extras" })).toEqual({
      kind: "frame",
      href: `${base}extras/behind%20the%20scenes.html`,
    });
    expect(resolveLink(`${base}stills`, { ...context, current: "stills" })).toEqual({ kind: "refuse" });
  });

  test("is refused when its path can't be read", () => {
    expect(follow(`${base}%E0%A4%A.html`)).toEqual({ kind: "refuse" });
  });
});

describe("a link from the site root", () => {
  const stored = "/api/artifacts/01a2/files/shared/Ember-web.mp4";

  test("saves a stored file, on the content host and on the viewer's", () => {
    const saved: LinkAction = { kind: "download", url: `${stored}?download=1` };
    expect(follow(`https://content.test${stored}`)).toEqual(saved);
    expect(follow(`https://docs.test${stored}`)).toEqual(saved);
    expect(follow(`https://docs.test/api/artifacts/01a2/files/me/a/b.zip`)).toMatchObject({
      kind: "download",
    });
  });

  test("goes somewhere in the viewer", () => {
    expect(follow("https://content.test/ember-content/two-breaths")).toEqual({
      kind: "route",
      path: "/ember-content/two-breaths",
    });
    expect(follow("https://docs.test/search?q=yeti#top")).toEqual({
      kind: "route",
      path: "/search?q=yeti#top",
    });
    expect(follow("https://docs.test/")).toEqual({ kind: "route", path: "/" });
  });

  test("never sends anyone to the rest of the API, or to another frame's files", () => {
    for (const path of [
      "/api/auth/sign-out",
      "/api/artifacts/01a2",
      "/api/artifacts/01a2/files/shared",
      "/api/artifacts/01a2/data/shared/votes",
      "/api",
      "/t/other-token/v7/film.html",
      "/_a/anchor.js",
      "//evil.test/x",
      // These act on arrival, or on the account of whoever arrives.
      "/s/share-token",
      "/join/invite-token",
      "/reset/reset-token",
      "/device",
      "/device/connect?code=ABCD",
      "/sign-in?next=/",
      "/settings/people",
      "/inbox/share",
      "/wikis/handbook/proposals/7",
    ]) {
      expect(follow(`https://content.test${path}`)).toEqual({ kind: "refuse" });
    }
  });
});

describe("a link to somewhere else", () => {
  test("opens another site, and mail", () => {
    expect(follow("https://cloud.example/public.php/dav/files/tok/Master.mp4")).toEqual({
      kind: "open",
      url: "https://cloud.example/public.php/dav/files/tok/Master.mp4",
    });
    expect(follow("mailto:owner@example.test")).toEqual({ kind: "open", url: "mailto:owner@example.test" });
  });

  test("refuses what isn't a web address", () => {
    for (const href of [
      "javascript:alert(1)",
      "data:text/html,x",
      "blob:https://content.test/1",
      "nonsense",
    ]) {
      expect(follow(href)).toEqual({ kind: "refuse" });
    }
  });
});

describe("what a link looks like when someone has to press it", () => {
  const page = (key: string) => ({
    href: `/demo/film/${key}`,
    title: key === "process" ? "How we made it" : key,
  });

  test("a page by its title, a place by its path, a file by its name, a site by its host", () => {
    expect(pressFor({ kind: "page", key: "process", hash: "#cast" }, page)).toEqual({
      href: "/demo/film/process#cast",
      label: "Open How we made it",
    });
    expect(pressFor({ kind: "route", path: "/demo/another?x=1" }, page)).toEqual({
      href: "/demo/another?x=1",
      label: "Open /demo/another",
    });
    expect(
      pressFor({ kind: "download", url: "/api/artifacts/a1/files/shared/The%20Cut.mp4?download=1" }, page),
    ).toEqual({
      href: "/api/artifacts/a1/files/shared/The%20Cut.mp4?download=1",
      label: "Download The Cut.mp4",
      download: true,
    });
    expect(pressFor({ kind: "open", url: "https://cloud.example/s/abc" }, page)).toEqual({
      href: "https://cloud.example/s/abc",
      label: "Open cloud.example",
      outside: true,
    });
    expect(pressFor({ kind: "open", url: "mailto:owner@example.test" }, page)).toMatchObject({
      label: "Open owner@example.test",
    });
  });

  test("nothing for what the frame opens itself, or what is refused", () => {
    expect(pressFor({ kind: "frame", href: "https://content.test/t/tok/v7/notes.html" }, page)).toBeNull();
    expect(pressFor({ kind: "refuse" }, page)).toBeNull();
  });
});

test("a stored file's address saves it and keeps its own query", () => {
  expect(downloadHref("/api/artifacts/01a2/files/shared/a.mp4")).toBe(
    "/api/artifacts/01a2/files/shared/a.mp4?download=1",
  );
  expect(downloadHref("/api/artifacts/01a2/files/shared/a.mp4?v=2#x")).toBe(
    "/api/artifacts/01a2/files/shared/a.mp4?v=2&download=1",
  );
  expect(downloadHref("/api/artifacts/01a2/versions/3")).toBeNull();
  expect(downloadHref("/ember-content/two-breaths")).toBeNull();
});

describe("whether a link was pressed on the page", () => {
  const press = { active: true, now: 60_000, ownPress: Number.NEGATIVE_INFINITY, followed: 0 };

  test("a press the browser counts, with none on the viewer's own controls, is followed", () => {
    expect(pressedThere("open", press)).toBe(true);
    expect(pressedThere("open", { ...press, active: false })).toBe(false);
  });

  test("while a press on the viewer could be the one counted, a link out is only offered", () => {
    for (const kind of ["open", "download", "route"] as const) {
      expect(pressedThere(kind, { ...press, ownPress: 58_000 })).toBe(false);
      expect(pressedThere(kind, { ...press, ownPress: 54_000 })).toBe(true);
    }
    // Still inside the artifact, whoever pressed.
    expect(pressedThere("page", { ...press, ownPress: 58_000 })).toBe(true);
  });

  test("one press is one link out", () => {
    expect(pressedThere("open", { ...press, followed: 59_800 })).toBe(false);
    expect(pressedThere("page", { ...press, followed: 59_800 })).toBe(true);
  });
});
