import { BridgeErrorCode, BridgeRequest, type DataScope, type UrlResponse } from "@artifacts/schema";
import { ApiFailure, api } from "../api.ts";
import { me } from "../session.ts";

const MAX_IN_FLIGHT = 8;
// This chunk loads with zod already, for BridgeRequest, so the codes come from the schema itself.
const CODES = new Set<string>(BridgeErrorCode.options);

export type AnchorMessage = {
  kind: "anchor.pick" | "anchor.locate" | "anchor.layout" | "anchor.comment" | "anchor.select";
  id?: unknown;
  anchor?: unknown;
  rects?: unknown;
  scrollTop?: unknown;
  scrollHeight?: unknown;
  /** anchor.select: the selected text and its first and last lines in the frame; none when nothing is. */
  first?: unknown;
  last?: unknown;
  exact?: unknown;
};

type Options = {
  iframe: HTMLIFrameElement;
  artifactId: string;
  canWrite: boolean;
  /** The first time a frame saves or reads, so the viewer can say where it goes. */
  onUse?(scope: DataScope): void;
  onAnchor?(message: AnchorMessage): void;
  /**
   * Someone followed a link in the frame, resolved to a whole address. Returns an address for the frame
   * to open itself, when the link is to one of its own files.
   */
  onLink?(href: string): string | undefined;
};

const path = (encoded: string) => encoded.split("/").map(encodeURIComponent).join("/");

/**
 * The viewer's side of the bridge (08). The artifact id comes from the iframe this viewer made, never
 * from the message, and only that iframe's window is listened to.
 */
export function startBridge({ iframe, artifactId, canWrite, onUse, onAnchor, onLink }: Options) {
  let inFlight = 0;
  const base = `/api/artifacts/${artifactId}`;

  async function run(op: BridgeRequest["op"]): Promise<unknown> {
    if (op.kind === "whoami")
      return { name: me.value?.name ?? "Guest", kind: me.value?.role ?? "guest", canWrite };
    onUse?.(op.scope);
    const data = `${base}/data/${op.scope}`;
    const files = `${base}/files/${op.scope}`;
    switch (op.kind) {
      case "get":
        return api(`${data}/${path(op.key)}`);
      case "list":
        return api(`${data}?${new URLSearchParams({ prefix: op.prefix ?? "", cursor: op.cursor ?? "" })}`);
      case "put": {
        const headers: Record<string, string> =
          op.ifMatch === "*" ? { "If-None-Match": "*" } : op.ifMatch ? { "If-Match": op.ifMatch } : {};
        return api(`${data}/${path(op.key)}`, { method: "PUT", headers, json: { value: op.value } });
      }
      case "delete":
        return api(`${data}/${path(op.key)}`, {
          method: "DELETE",
          headers: op.ifMatch ? { "If-Match": op.ifMatch } : {},
        });
      case "file.put":
        return api(`${files}/${path(op.name)}`, {
          method: "PUT",
          headers: { "Content-Type": op.blob.type || "application/octet-stream" },
          body: op.blob,
        });
      case "file.url": {
        const { url } = await api<UrlResponse>(`${files}/${path(op.name)}`, {
          headers: { Accept: "application/json" },
        });
        return url;
      }
      case "file.list":
        return api(files);
      case "file.delete":
        return api(`${files}/${path(op.name)}`, { method: "DELETE" });
    }
  }

  const onMessage = async (event: MessageEvent) => {
    // The source check is what matters: an opaque frame's origin is just "null" (08). A message from a
    // window that has since closed has no source, and a detached iframe has no contentWindow: null
    // equals null, so that case is refused outright.
    if (!event.source || event.source !== iframe.contentWindow || event.data?.artifacts !== 1) return;
    const { kind } = event.data;
    if (kind === "link.hello" || kind === "link") {
      if (!onLink) return;
      const frame = event.source as Window;
      if (kind === "link.hello") frame.postMessage({ artifacts: 1, kind: "link.ready" }, "*");
      else if (typeof event.data.href === "string" && event.data.href.length <= 4096) {
        const go = onLink(event.data.href);
        if (go) frame.postMessage({ artifacts: 1, kind: "link.go", href: go }, "*");
      }
      return;
    }
    if (
      kind === "anchor.pick" ||
      kind === "anchor.locate" ||
      kind === "anchor.layout" ||
      kind === "anchor.comment" ||
      kind === "anchor.select"
    ) {
      onAnchor?.(event.data);
      return;
    }
    const target = event.source as Window;
    const parsed = BridgeRequest.safeParse(event.data);
    if (!parsed.success) {
      // Answered, so a bad key fails in the frame instead of waiting forever.
      const error = { code: "invalid", message: "That isn't a valid request." };
      if (typeof event.data.id === "string")
        target.postMessage({ artifacts: 1, id: event.data.id, ok: false, error }, "*");
      return;
    }
    const { id, op } = parsed.data;
    const reply = (body: object) => target.postMessage({ artifacts: 1, id, ...body }, "*");
    if (inFlight >= MAX_IN_FLIGHT) {
      return reply({ ok: false, error: { code: "rate_limited", message: "Too many requests at once." } });
    }
    inFlight += 1;
    try {
      reply({ ok: true, result: await run(op) });
    } catch (failure) {
      const code = failure instanceof ApiFailure && CODES.has(failure.code) ? failure.code : "invalid";
      reply({
        ok: false,
        error: { code, message: failure instanceof Error ? failure.message : "That didn't work." },
      });
    } finally {
      inFlight -= 1;
    }
  };

  addEventListener("message", onMessage);
  return () => removeEventListener("message", onMessage);
}
