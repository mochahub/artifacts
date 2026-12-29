import { PublishCommit, PublishPrepare } from "@artifacts/schema";
import { BoardCreateRequest } from "@artifacts/schema/boards";
import { agentOf, type Caller, limiterKey, namedAgent } from "../auth/caller.ts";
import { createBoard } from "../boards/create.ts";
import type { Deps } from "../deps.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import type { Routes } from "../http/routes.ts";
import { Slots } from "../http/slots.ts";
import type { Publisher } from "./publisher.ts";

/**
 * Commits one caller runs at once: each holds a pool connection, and waits on its artifact's lock while it
 * does. More wait their turn without one, and past the line they're refused.
 */
export const OPEN_COMMITS_MAX = 4;
export const WAITING_COMMITS_MAX = 32;
/** One per server, so test servers stay apart. */
const commitSlots = new WeakMap<object, Slots>();

/** Waits for one of the caller's commit slots; call the returned release when the commit ends. */
export async function beginCommit(deps: Deps, caller: Caller): Promise<() => void> {
  const slots = commitSlots.get(deps.limits) ?? new Slots(OPEN_COMMITS_MAX, WAITING_COMMITS_MAX);
  commitSlots.set(deps.limits, slots);
  const release = await slots.take(limiterKey(caller) ?? "none");
  if (!release)
    throw new ApiError("rate_limited", "Too many publishes at once. Try again when one finishes.", {
      retryAfter: 1,
    });
  return release;
}

export function publishRoutes(routes: Routes, publisher: Publisher, deps: Deps) {
  routes.post("/api/publish/prepare", { action: "artifact.publish", inHandler: true }, async (c) =>
    c.json(await publisher.prepare(c.var, await parseBody(c, PublishPrepare))),
  );

  routes.post("/api/publish/commit", { action: "artifact.publish", inHandler: true }, async (c) => {
    const release = await beginCommit(deps, c.var.caller);
    try {
      return c.json(await publisher.commit(c.var, await parseBody(c, PublishCommit)));
    } finally {
      release();
    }
  });

  // A native-only board: the publish pipeline with an empty native canvas page `board` (14).
  routes.post("/api/boards", { action: "artifact.publish", inHandler: true }, async (c) =>
    c.json(
      await createBoard(
        deps,
        publisher,
        c.var,
        await parseBody(c, BoardCreateRequest),
        agentOf(c.var.caller, namedAgent(c)),
      ),
    ),
  );
}
