import { describe, expect, test } from "bun:test";
import { downloadHref, type LinkAction, type LinkContext, resolveLink } from "./links.ts";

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
  test("opens the page that file is", () => {
    expect(follow(`${base}process.html`)).toEqual({ kind: "page", key: "process" });
    expect(follow(`${base}process.html?x=1#cast`)).toEqual({ kind: "page", key: "process" });
    expect(follow(`${base}extras/behind%20the%20scenes.html`)).toEqual({ kind: "page", key: "extras" });
  });

  test("opens a page with no file of its own by its id", () => {
    expect(follow(`${base}stills`)).toEqual({ kind: "page", key: "stills" });
  });

  test("is the frame's own when it is the page already shown, or no page at all", () => {
    expect(follow(`${base}film.html`)).toEqual({ kind: "frame", href: `${base}film.html` });
    expect(follow(`${base}notes/appendix.html`)).toEqual({
      kind: "frame",
      href: `${base}notes/appendix.html`,
    });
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
