import { afterEach, expect, test } from "bun:test";
import * as Y from "yjs";
import { connect, type Provider, type UnsentStore, unsentKey } from "../src/client.ts";
import {
  Awareness,
  controlMessage,
  readMessage,
  SYNC_STEP,
  syncStep1,
  syncStep2,
  syncUpdate,
} from "../src/sync.ts";

/** The far end of the client's socket, speaking as the server does. */
class Wire {
  readyState = 1;
  binaryType = "arraybuffer";
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sent: Uint8Array[] = [];
  send(message: Uint8Array) {
    this.sent.push(message);
  }
  close() {}
  receive(message: Uint8Array) {
    this.onmessage?.({ data: message.slice().buffer } as MessageEvent);
  }
  hello() {
    this.receive(controlMessage({ t: "hello", author: "me", epoch: 1, seq: 1, version: 1, canAccept: true }));
  }
  /** What the client answers to a server that holds nothing. */
  answer() {
    this.sent.length = 0;
    this.receive(syncStep1(new Y.Doc()));
    for (const message of this.sent) {
      const read = readMessage(message);
      if (read.type === "sync" && read.step === SYNC_STEP.step2) return read.payload;
    }
    throw new Error("no answer");
  }
}

const providers: Provider[] = [];
afterEach(() => {
  for (const provider of providers.splice(0)) provider.destroy();
});

/** A document's text, and each change to it as its own update. */
const writer = () => {
  const ydoc = new Y.Doc();
  const updates: Uint8Array[] = [];
  ydoc.on("update", (update: Uint8Array) => updates.push(update));
  const write = (text: string) => ydoc.getText("t").insert(ydoc.getText("t").length, text);
  return { ydoc, updates, write };
};

const open = async (stored: Uint8Array[] = []) => {
  const saved = new Map([[unsentKey("page", 1), stored]]);
  const store: UnsentStore = {
    get: async (key) => saved.get(key) ?? [],
    set: async (key, updates) => void saved.set(key, updates),
    keys: async () => [...saved.keys()],
  };
  const wire = new Wire();
  const ydoc = new Y.Doc();
  const provider = connect("page", 1, ydoc, new Awareness(ydoc), {
    url: "ws://test",
    socket: () => wire as unknown as WebSocket,
    store,
  });
  providers.push(provider);
  while (!wire.onmessage) await Bun.sleep(1);
  wire.hello();
  return { ydoc, wire, provider, saved, text: () => ydoc.getText("t").toString() };
};

/** Whether applying an update to an empty document leaves some of it waiting. */
const waits = (update: Uint8Array) => {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, update);
  return ydoc.store.pendingStructs !== null || ydoc.store.pendingDs !== null;
};

test("content that no draft holds is forgotten once the server has sent all it has", async () => {
  const server = writer();
  server.write("Saved. ");
  const lost = writer();
  Y.applyUpdate(lost.ydoc, Y.encodeStateAsUpdate(server.ydoc));
  lost.updates.length = 0;
  lost.write("Never sent. ");
  lost.write("Built on it. ");
  // Kept by an earlier visit: a page with a gap in it.
  const kept = Y.mergeUpdates([Y.encodeStateAsUpdate(server.ydoc), lost.updates[1] as Uint8Array]);

  const client = await open([kept]);
  expect(waits(client.wire.answer())).toBe(true);
  client.wire.receive(syncStep2(server.ydoc));
  expect(client.text()).toBe("Saved. ");
  expect(waits(client.wire.answer())).toBe(false);

  // What they write next is kept, and sent, without it.
  client.ydoc.getText("t").insert(7, "Mine.");
  expect(client.text()).toBe("Saved. Mine.");
  client.provider.destroy();
  while (client.saved.get(unsentKey("page", 1))?.[0] === kept) await Bun.sleep(1);
  const [state] = client.saved.get(unsentKey("page", 1)) as [Uint8Array];
  expect(waits(state)).toBe(false);
  const reopened = new Y.Doc();
  Y.applyUpdate(reopened, state);
  expect(reopened.getText("t").toString()).toBe("Saved. Mine.");
});

test("a change relayed before the server's answer still lands, and so does the reader's own work", async () => {
  const server = writer();
  server.write("One. ");
  const client = await open();
  // Someone else's change arrives first: it builds on text this client hasn't been sent yet.
  server.write("Two. ");
  client.wire.receive(syncUpdate(server.updates[1] as Uint8Array));
  expect(client.text()).toBe("");
  client.ydoc.getText("t").insert(0, "Mine. ");
  client.wire.receive(syncStep2(server.ydoc));
  expect(client.text()).toContain("One. Two. ");
  expect(client.text()).toContain("Mine. ");
  const back = new Y.Doc();
  Y.applyUpdate(back, client.wire.answer());
  expect(back.getText("t").toString()).toBe(client.text());

  // The same after a reconnect, where the client has most of it already.
  server.write("Three. ");
  server.write("Four. ");
  client.wire.receive(syncUpdate(server.updates[3] as Uint8Array));
  client.wire.hello();
  client.wire.receive(syncStep2(server.ydoc, Y.encodeStateVector(client.ydoc)));
  expect(client.text()).toContain("One. Two. Three. Four. ");
});
