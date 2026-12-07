import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import script from "./anchor.js" with { type: "text" };

const rect = { left: 10, top: 20, width: 100, height: 200 };
function frame() {
  const anchor = {
    getAttribute: () => "billing",
    getClientRects: () => [rect],
    getBoundingClientRect: () => rect,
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
    documentElement: { scrollTop: 450, scrollHeight: 1800 },
    elementFromPoint: () => hit,
    querySelectorAll: (selector: string) => selectors.get(selector) ?? [],
  };
  const listeners = new Map<string, (event: unknown) => void>();
  const sent: unknown[] = [];
  const parent = { postMessage: (message: unknown) => sent.push(message) };
  const window = {
    parent,
    addEventListener: (kind: string, listener: (event: unknown) => void) => listeners.set(kind, listener),
    requestAnimationFrame: () => {},
    getSelection: () => "Selected text",
  };
  runInNewContext(script, {
    window,
    document,
    CSS: { escape: (s: string) => s },
    ResizeObserver: class {
      observe() {}
    },
  });
  return {
    hit,
    anchor,
    send(data: object, source: unknown = parent) {
      listeners.get("message")?.({ source, data: { artifacts: 1, ...data } });
      return sent.at(-1);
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
