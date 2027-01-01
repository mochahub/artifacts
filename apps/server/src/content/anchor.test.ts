import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import script from "./anchor.js" with { type: "text" };

const rect = { left: 10, top: 20, width: 100, height: 200 };
function frame(selection: unknown = "Selected text") {
  const anchor = {
    getAttribute: () => "billing",
    getClientRects: () => [rect],
    getBoundingClientRect: () => rect,
    dispatchEvent: (event: (typeof shown)[number]) => shown.push(event),
  };
  const section = { id: "main", localName: "section" };
  const hit = {
    id: "",
    localName: "p",
    parentElement: section,
    previousElementSibling: { id: "", localName: "p" },
    getBoundingClientRect: () => rect,
    getClientRects: () => [rect],
    closest: () => undefined as typeof anchor | undefined,
  };
  const selectors = new Map<string, unknown[]>([
    ["#main", [section]],
    ["#main > p:nth-of-type(2)", [hit]],
    ["[data-anchor]", [anchor]],
  ]);
  const document = {
    baseURI: "https://content.test/t/tok/v3/film.html",
    documentElement: {
      scrollTop: 450,
      scrollHeight: 1800,
      scrollBy: (to: { top: number; left: number }) => scrolls.push({ by: to.top, across: to.left }),
      scrollTo: (to: { top: number }) => scrolls.push({ to: to.top }),
    },
    body: {},
    elementFromPoint: () => hit,
    querySelectorAll: (selector: string) => selectors.get(selector) ?? [],
    addEventListener: (kind: string, listener: (event: unknown) => void) =>
      listeners.set(`document.${kind}`, listener),
  };
  const scrolls: object[] = [];
  const shown: { type: string; bubbles: boolean }[] = [];
  let resized = () => {};
  const page = { overflow: "visible", overflowY: "visible", position: "static" };
  const listeners = new Map<string, (event: unknown) => void>();
  let frames: (() => void)[] = [];
  const sent: unknown[] = [];
  const parent = { postMessage: (message: unknown) => sent.push(message) };
  const went: string[] = [];
  const window = {
    parent,
    location: {
      origin: "https://content.test",
      pathname: "/t/tok/v3/film.html",
      search: "",
      assign: (href: string) => went.push(href),
    },
    addEventListener: (kind: string, listener: (event: unknown) => void) => listeners.set(kind, listener),
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
    getSelection: () => selection,
    getComputedStyle: () => page,
    setTimeout: () => 0,
    innerWidth: 400,
    innerHeight: 1000,
  };
  runInNewContext(script, {
    window,
    document,
    URL,
    CSS: { escape: (s: string) => s },
    ResizeObserver: class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
    },
    CustomEvent: class {
      constructor(
        readonly type: string,
        readonly init: object,
      ) {
        Object.assign(this, init);
      }
    },
  });
  return {
    hit,
    anchor,
    went,
    /** How the page was scrolled, the events its elements got, and the style every element has. */
    scrolls,
    shown,
    page,
    resize: () => resized(),
    /** Clicks a link with this href, and returns whether the page kept the click and what the viewer heard. */
    click(href: string | object, event: Record<string, unknown> = {}) {
      const before = sent.length;
      let prevented = false;
      const link = { getAttribute: () => href, href: typeof href === "string" ? href : { baseVal: "x" } };
      listeners.get("document.click")?.({
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        defaultPrevented: false,
        target: { closest: () => link },
        preventDefault() {
          prevented = true;
        },
        ...event,
      });
      return { prevented, sent: sent.length > before ? sent.at(-1) : undefined };
    },
    /** Fires a page event, then runs the next frame, and returns what the viewer heard. */
    fire(kind: string) {
      listeners.get(kind)?.({});
      const before = sent.length;
      const due = frames;
      frames = [];
      for (const callback of due) callback();
      return sent.slice(before);
    },
    send(data: object, source: unknown = parent) {
      const before = sent.length;
      listeners.get("message")?.({ source, data: { artifacts: 1, ...data } });
      return sent.length > before ? sent.at(-1) : undefined;
    },
    keydown(event: Record<string, unknown>) {
      const before = sent.length;
      let prevented = false;
      listeners.get("keydown")?.({
        key: "c",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        target: { tagName: "BODY" },
        preventDefault() {
          prevented = true;
        },
        ...event,
      });
      return { prevented, sent: sent.length > before ? sent.at(-1) : undefined };
    },
  };
}

test("asks the viewer whether it takes links, as soon as it runs", () => {
  const { fire } = frame();
  expect(fire("none")[0]).toBeDefined();
  const { send } = frame();
  // Nothing is sent back for a message that asks for nothing.
  expect(send({ kind: "link.ready" })).toBeUndefined();
});

test("picks a short CSS path with an ID and sibling index, normalizes the hit, and records scroll and text", () => {
  const { send } = frame();
  expect(send({ kind: "anchor.pick", id: 1, at: { x: 35, y: 120 } })).toEqual({
    artifacts: 1,
    kind: "anchor.pick",
    id: 1,
    anchor: {
      type: "dom",
      path: "#main > p:nth-of-type(2)",
      x: 0.25,
      y: 0.5,
      scroll: 0.25,
      quote: { exact: "Selected text", prefix: "", suffix: "" },
    },
  });
});

test("prefers a stable anchor and clamps a hit to the element's bounds", () => {
  const { send, hit, anchor } = frame();
  hit.closest = () => anchor;
  expect(send({ kind: "anchor.pick", at: { x: 0, y: 250 } })).toMatchObject({
    anchor: { type: "dom", path: "billing", x: 0, y: 1 },
  });
});

test("locates both kinds of paths, returns null for a missing target and ignores other senders", () => {
  const { send } = frame();
  const request = {
    kind: "anchor.locate",
    id: 2,
    anchors: ["billing", "#main > p:nth-of-type(2)", "missing"].map((path) => ({ type: "dom", path })),
  };
  expect(send(request, {})).toBeUndefined();
  expect(send(request)).toMatchObject({
    id: 2,
    rects: [rect, rect, null],
    scrollTop: 450,
    scrollHeight: 1800,
  });
});

test("forwards a bare C keydown to start commenting, ignoring modifiers and typing targets", () => {
  const { keydown } = frame();
  expect(keydown({})).toEqual({ prevented: true, sent: { artifacts: 1, kind: "anchor.comment" } });
  expect(keydown({ metaKey: true })).toEqual({ prevented: false, sent: undefined });
  expect(keydown({ target: { tagName: "INPUT" } })).toEqual({ prevented: false, sent: undefined });
  expect(keydown({ target: { tagName: "DIV", isContentEditable: true } })).toEqual({
    prevented: false,
    sent: undefined,
  });
});

test("reports the selection's text and first and last lines, but not while the mouse is down", () => {
  const line = (top: number) => ({ left: 40, top, width: 300, height: 20, right: 340, bottom: top + 20 });
  let text = "  Daily board has a proven par  ";
  const selection = {
    get rangeCount() {
      return text ? 1 : 0;
    },
    toString: () => text,
    getRangeAt: () => ({ getClientRects: () => [line(100), line(120), line(140)] }),
  };
  const { fire } = frame(selection);
  const selected = {
    artifacts: 1,
    kind: "anchor.select",
    first: { left: 40, top: 100, width: 300, height: 20 },
    last: { left: 40, top: 140, width: 300, height: 20 },
    exact: "Daily board has a proven par",
  };
  // The first frame, from loading, already reports it, after the layout.
  expect(fire("none")).toEqual([{ artifacts: 1, kind: "anchor.layout" }, selected]);
  expect(fire("mousedown")).toEqual([]);
  expect(fire("document.selectionchange")).toEqual([
    { artifacts: 1, kind: "anchor.layout" },
    { artifacts: 1, kind: "anchor.select" },
  ]);
  expect(fire("mouseup").at(-1)).toEqual(selected);
  // Scrolling moves it, so it's reported again.
  expect(fire("scroll").at(-1)).toEqual(selected);
  text = " ";
  expect(fire("document.selectionchange").at(-1)).toEqual({ artifacts: 1, kind: "anchor.select" });
});

test("hands a followed link to the viewer, whole, once the viewer takes links", () => {
  const { click, send } = frame();
  // Before the viewer answers, a link is the browser's: an older viewer would never open it.
  expect(click("process.html")).toEqual({ prevented: false, sent: undefined });
  send({ kind: "link.ready" });
  const handed = (href: string) => ({ prevented: true, sent: { artifacts: 1, kind: "link", href } });
  expect(click("process.html")).toEqual(handed("https://content.test/t/tok/v3/process.html"));
  expect(click("../v3/media/cut.mp4")).toEqual(handed("https://content.test/t/tok/v3/media/cut.mp4"));
  expect(click("/api/artifacts/a1/files/shared/Cut.mp4")).toEqual(
    handed("https://content.test/api/artifacts/a1/files/shared/Cut.mp4"),
  );
  expect(click("https://cloud.example/s/abc")).toEqual(handed("https://cloud.example/s/abc"));
  expect(click("mailto:owner@example.test")).toEqual(handed("mailto:owner@example.test"));
});

test("leaves the page its own clicks: jumps within it, handled clicks, new-tab clicks and odd links", () => {
  const { click, send } = frame();
  send({ kind: "link.ready" });
  const own = { prevented: false, sent: undefined };
  expect(click("#files")).toEqual(own);
  expect(click("#")).toEqual(own);
  expect(click("film.html#files")).toEqual(own);
  expect(click("javascript:void 0")).toEqual(own);
  expect(click("http://[bad")).toEqual(own);
  // An SVG link's href is an object, not text.
  expect(click({})).toEqual(own);
  expect(click("process.html", { defaultPrevented: true })).toEqual(own);
  expect(click("process.html", { metaKey: true })).toEqual(own);
  expect(click("process.html", { button: 1 })).toEqual(own);
  expect(click("process.html", { target: { closest: () => null } })).toEqual(own);
});

test("opens a file itself when the viewer sends the link back, and only for the viewer", () => {
  const { send, went } = frame();
  send({ kind: "link.go", href: "https://content.test/t/tok/v3/notes.html" }, {});
  expect(went).toEqual([]);
  send({ kind: "link.go", href: 7 });
  send({ kind: "link.go", href: "https://content.test/t/tok/v3/notes.html" });
  expect(went).toEqual(["https://content.test/t/tok/v3/notes.html"]);
});

const show = (path: string, extra: object = {}) => ({
  kind: "anchor.show",
  anchor: { type: "dom", path, x: 0.5, y: 0.5, scroll: 0.5 },
  ...extra,
});

test("scrolls a comment's place into view and tells the page, only for the viewer", () => {
  const { send, scrolls, shown } = frame();
  send(show("billing"), {});
  expect(scrolls).toEqual([]);
  // The element runs from 20 to 220 in a frame 1000 high, too near the top: it goes in the middle.
  send(show("billing"));
  expect(scrolls).toEqual([{ by: -380, across: 0 }]);
  expect(shown).toMatchObject([{ type: "artifacts:show", bubbles: true }]);
});

test("scrolls to where the page was when the place is gone, higher when a sheet covers the foot", () => {
  const { send, scrolls } = frame();
  send(show("missing"));
  send(show("missing", { view: 0.5 }));
  expect(scrolls).toEqual([{ to: 900 }, { to: 1150 }]);
});

test("leaves a page alone that doesn't scroll, or a place that is fixed on it", () => {
  const { send, scrolls, page } = frame();
  page.overflowY = "hidden";
  send(show("billing"));
  send(show("missing"));
  page.overflowY = "visible";
  page.position = "fixed";
  send(show("billing"));
  expect(scrolls).toEqual([]);
});

test("keeps the place in view while the page settles, until the reader does something", () => {
  const { send, scrolls, resize, fire } = frame();
  send(show("billing"));
  resize();
  expect(scrolls).toHaveLength(2);
  fire("wheel");
  resize();
  expect(scrolls).toHaveLength(2);
});
