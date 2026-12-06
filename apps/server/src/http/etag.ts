import { createHash } from "node:crypto";
import type { Context } from "hono";

/** If-None-Match uses weak comparison for GET, including tags from a compressing proxy. */
export function matchesEtag(header: string | undefined, etag: string) {
  return (header ?? "").split(",").some((tag) => {
    const value = tag.trim().replace(/^W\//, "");
    return value === etag || value === "*";
  });
}

/** List and detail GETs answer 304 when nothing changed, which is what MVP polling leans on (03). */
export function etagJson(c: Context, body: unknown) {
  const text = JSON.stringify(body);
  const etag = `"${createHash("sha256").update(text).digest("base64url").slice(0, 22)}"`;
  c.header("ETag", etag);
  c.header("Cache-Control", "private, no-cache");
  if (matchesEtag(c.req.header("if-none-match"), etag)) return c.body(null, 304);
  return c.body(text, 200, { "Content-Type": "application/json; charset=utf-8" });
}
