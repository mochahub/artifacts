import { PublishCommit, PublishPrepare } from "@artifacts/schema";
import { BoardCreateRequest } from "@artifacts/schema/boards";
import { agentOf, type Caller, limiterKey } from "../auth/caller.ts";
import { createBoard } from "../boards/create.ts";
import type { Deps } from "../deps.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import type { Routes } from "../http/routes.ts";
import type { Publisher } from "./publisher.ts";

/** Commits one caller may have open at once: each holds a pool connection, so nobody takes a large share. */
export const OPEN_COMMITS_MAX = 4;
/** Per process, like the rate limits; one counter per server so test servers stay apart. */
const openCommits = new WeakMap<object, Map<string, number>>();

/** Counts an open commit for this caller; call the returned release when it ends. */
export function beginCommit(deps: Deps, caller: Caller): () => void {
  const key = limiterKey(caller) ?? "none";
  const open = openCommits.get(deps.limits) ?? new Map<string, number>();
  openCommits.set(deps.limits, open);
  if ((open.get(key) ?? 0) >= OPEN_COMMITS_MAX)
    throw new ApiError("rate_limited", "Too many publishes at once. Try again when one finishes.", {
      retryAfter: 1,
    });
  open.set(key, (open.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (open.get(key) ?? 1) - 1;
    if (left > 0) open.set(key, left);
    else open.delete(key);
  };
}

export function publishRoutes(routes: Routes, publisher: Publisher, deps: Deps) {
  routes.post("/api/publish/prepare", { action: "artifact.publish", inHandler: true }, async (c) =>
    c.json(await publisher.prepare(c.var, await parseBody(c, PublishPrepare))),
  );

  routes.post("/api/publish/commit", { action: "artifact.publish", inHandler: true }, async (c) => {
    const release = beginCommit(deps, c.var.caller);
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
        agentOf(c.var.caller, null),
      ),
    ),
  );
}
