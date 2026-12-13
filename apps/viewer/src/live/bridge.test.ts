import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type AnchorMessage, startBridge } from "./bridge.ts";

type Listener = (event: MessageEvent) => unknown;
const realAdd = globalThis.addEventListener;
const realRemove = globalThis.removeEventListener;
const realFetch = globalThis.fetch;
let listeners: Listener[] = [];
let fetched: string[] = [];

beforeEach(() => {
  listeners = [];
  fetched = [];
  globalThis.addEventListener = ((type: string, fn: Listener) => {
    if (type === "message") listeners.push(fn);
  }) as typeof addEventListener;
  globalThis.removeEventListener = ((_type: string, fn: Listener) => {
    listeners = listeners.filter((entry) => entry !== fn);
  }) as typeof removeEventListener;
  globalThis.fetch = (async (url: string) => {
    fetched.push(String(url));
    return new Response("{}");
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.addEventListener = realAdd;
  globalThis.removeEventListener = realRemove;
  globalThis.fetch = realFetch;
});

const windowSpy = () => {
  const sent: { message: unknown; target: string }[] = [];
  return { sent, postMessage: (message: unknown, target: string) => sent.push({ message, target }) };
};
const deliver = async (source: unknown, data: unknown) => {
  for (const listener of listeners) await listener({ source, data } as unknown as MessageEvent);
};
const start = (contentWindow: unknown) =>
  startBridge({
    iframe: { contentWindow } as unknown as HTMLIFrameElement,
    artifactId: "art-1",
    canWrite: true,
  });

describe("the bridge's sender check", () => {
  test("answers its own iframe, to that window only", async () => {
    const frame = windowSpy();
    start(frame);
    await deliver(frame, { artifacts: 1, id: "a", op: { kind: "whoami" } });
    expect(frame.sent).toHaveLength(1);
    expect(frame.sent[0]?.message).toMatchObject({ artifacts: 1, id: "a", ok: true });
    expect(frame.sent[0]?.target).toBe("*");
  });

  test("ignores another window, for every kind of request", async () => {
    const frame = windowSpy();
    const other = windowSpy();
    start(frame);
    const ops = [
      { kind: "get", scope: "shared", key: "votes" },
      { kind: "list", scope: "me" },
      { kind: "put", scope: "shared", key: "votes", value: 1 },
      { kind: "delete", scope: "shared", key: "votes" },
      { kind: "file.put", scope: "me", name: "a.png", blob: new Blob(["x"]) },
      { kind: "file.url", scope: "me", name: "a.png" },
      { kind: "file.list", scope: "me" },
      { kind: "file.delete", scope: "me", name: "a.png" },
      { kind: "whoami" },
    ];
    for (const op of ops) await deliver(other, { artifacts: 1, id: "x", op });
    expect(other.sent).toEqual([]);
    expect(frame.sent).toEqual([]);
    expect(fetched).toEqual([]);
  });

  test("ignores a message with no source when the iframe has no window", async () => {
    start(null);
    await deliver(null, {
      artifacts: 1,
      id: "x",
      op: { kind: "put", scope: "shared", key: "votes", value: 1 },
    });
    expect(fetched).toEqual([]);
  });

  test("ignores a message from the right window that isn't the protocol", async () => {
    const frame = windowSpy();
    start(frame);
    await deliver(frame, { artifacts: 2, id: "x", op: { kind: "whoami" } });
    await deliver(frame, "hello");
    await deliver(frame, null);
    expect(frame.sent).toEqual([]);
  });

  test("only accepts anchor messages from the current iframe", async () => {
    const frame = windowSpy();
    const other = windowSpy();
    const received: AnchorMessage[] = [];
    const iframe = { contentWindow: frame as typeof frame | null };
    startBridge({
      iframe: iframe as unknown as HTMLIFrameElement,
      artifactId: "art-1",
      canWrite: false,
      onAnchor: (data) => received.push(data),
    });

    for (const kind of [
      "anchor.pick",
      "anchor.locate",
      "anchor.layout",
      "anchor.comment",
      "anchor.select",
    ] as const) {
      const message = { artifacts: 1, kind };
      await deliver(other, message);
      await deliver(null, message);
      await deliver(frame, { ...message, artifacts: 2 });
      expect(received).not.toContainEqual(message);
      await deliver(frame, message);
      expect(received.at(-1)).toEqual(message);
    }
    iframe.contentWindow = null;
    await deliver(null, { artifacts: 1, kind: "anchor.layout" });
    expect(received).toHaveLength(5);
    expect(fetched).toEqual([]);
    expect(frame.sent).toEqual([]);
  });

  test("a key that climbs out is answered as invalid and never fetched", async () => {
    const frame = windowSpy();
    start(frame);
    await deliver(frame, {
      artifacts: 1,
      id: "k",
      op: { kind: "get", scope: "shared", key: "../../people" },
    });
    expect(frame.sent[0]?.message).toMatchObject({ id: "k", ok: false, error: { code: "invalid" } });
    expect(fetched).toEqual([]);
  });

  test("takes links only from its own iframe, and sends back the ones the frame should open", async () => {
    const frame = windowSpy();
    const other = windowSpy();
    const followed: string[] = [];
    startBridge({
      iframe: { contentWindow: frame } as unknown as HTMLIFrameElement,
      artifactId: "art-1",
      canWrite: false,
      onLink(href) {
        followed.push(href);
        return href.endsWith("notes.html") ? href : undefined;
      },
    });
    await deliver(other, { artifacts: 1, kind: "link.hello" });
    await deliver(other, { artifacts: 1, kind: "link", href: "https://evil.test/" });
    expect(other.sent).toEqual([]);
    expect(followed).toEqual([]);

    await deliver(frame, { artifacts: 1, kind: "link.hello" });
    expect(frame.sent.at(-1)?.message).toEqual({ artifacts: 1, kind: "link.ready" });
    await deliver(frame, { artifacts: 1, kind: "link", href: "https://content.test/t/a/v1/process.html" });
    await deliver(frame, { artifacts: 1, kind: "link", href: 42 });
    await deliver(frame, { artifacts: 1, kind: "link", href: `https://x.test/${"a".repeat(5000)}` });
    expect(followed).toEqual(["https://content.test/t/a/v1/process.html"]);
    expect(frame.sent).toHaveLength(1);

    await deliver(frame, { artifacts: 1, kind: "link", href: "https://content.test/t/a/v1/notes.html" });
    expect(frame.sent.at(-1)?.message).toEqual({
      artifacts: 1,
      kind: "link.go",
      href: "https://content.test/t/a/v1/notes.html",
    });
    expect(fetched).toEqual([]);
  });

  test("a viewer that takes no links never says it does", async () => {
    const frame = windowSpy();
    start(frame);
    await deliver(frame, { artifacts: 1, kind: "link.hello" });
    await deliver(frame, { artifacts: 1, kind: "link", href: "https://content.test/t/a/v1/process.html" });
    expect(frame.sent).toEqual([]);
  });

  test("stops listening when stopped", () => {
    const stop = start(windowSpy());
    expect(listeners).toHaveLength(1);
    stop();
    expect(listeners).toHaveLength(0);
  });
});
