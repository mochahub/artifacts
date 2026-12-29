import { dropParked } from "@artifacts/doc/sync";
import * as Y from "yjs";

/**
 * Yjs keeps an update that builds on content it hasn't seen, and applies it when that content arrives,
 * long after anyone checked it. A draft never holds one (`dropParked`): a change is checked and lands, or
 * it isn't in.
 */

/** Whether everything an update builds on or deletes is in the document already, or in the update. */
export function standsOn(ydoc: Y.Doc, update: Uint8Array): boolean {
  const { structs, ds } = Y.decodeUpdate(update);
  const ends = new Map<number, number>();
  const end = (client: number) => ends.get(client) ?? Y.getState(ydoc.store, client);
  for (const struct of structs) {
    if (struct instanceof Y.Skip) continue;
    const { client, clock } = struct.id;
    if (clock > end(client)) return false;
    ends.set(client, Math.max(end(client), clock + struct.length));
  }
  const has = (id: unknown) => !(id instanceof Y.ID) || id.clock < end(id.client);
  for (const struct of structs)
    if (struct instanceof Y.Item && !(has(struct.origin) && has(struct.rightOrigin) && has(struct.parent)))
      return false;
  for (const [client, deleted] of ds.clients)
    for (const { clock, len } of deleted) if (clock + len > end(client)) return false;
  return true;
}

/** Whether the document already has everything an update brings: content, deletions and all. */
export function alreadyIn(ydoc: Y.Doc, update: Uint8Array): boolean {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc));
  let changed = false;
  copy.on("update", () => {
    changed = true;
  });
  Y.applyUpdate(copy, update);
  const whole = !dropParked(copy) && !changed;
  copy.destroy();
  return whole;
}
