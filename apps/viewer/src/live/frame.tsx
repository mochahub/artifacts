import type { Artifact, ContentToken, DataScope, VersionPage } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { useLocation } from "preact-iso";
import { message, post } from "../api.ts";
import { artifactHref } from "../paths.ts";
import { type AnchorMessage, startBridge } from "./bridge.ts";
import { resolveLink } from "./links.ts";

type Props = {
  artifact: Artifact;
  version: number;
  path: string;
  /** The page this frame shows and the pages beside it, so a link to one of them opens it here. */
  page?: string;
  pages?: readonly VersionPage[];
  width?: number;
  height?: number;
  onUse?(scope: DataScope): void;
  onAnchor?(message: AnchorMessage): void;
  onFrameLoad?(iframe: HTMLIFrameElement): void;
};

/** A live page in its sandbox: only allow-scripts, never allow-same-origin (04). */
export function LiveFrame({ artifact, version, path, page, pages, width, height, ...events }: Props) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const src = useSignal<string | null>(null);
  const error = useSignal<string | null>(null);
  const blocked = useSignal<string | null>(null);
  const { route } = useLocation();
  // Keep the bridge attached while its handlers change.
  const handlers = useRef(events);
  handlers.current = events;
  const base = useRef("");

  /** The page owns its navigation (08): the viewer only carries out what a link there names. */
  const follow = useRef((_href: string): string | undefined => undefined);
  follow.current = (href) => {
    const action = resolveLink(href, {
      base: base.current,
      origin: location.origin,
      current: page ?? "",
      pages: (pages ?? []).map((entry) => ({
        key: entry.key,
        path: entry.kind === "prototype" ? (entry.meta.livePath ?? null) : null,
      })),
    });
    if (action.kind === "frame") return action.href;
    if (action.kind === "page") route(artifactHref(artifact, action.key));
    else if (action.kind === "route") route(action.path);
    else if (action.kind === "download") saveFile(action.url);
    // A browser that won't open a tab for a click it didn't see gets a link the person can press.
    else if (action.kind === "open" && !openTab(action.url)) blocked.value = action.url;
    return undefined;
  };

  useEffect(() => {
    post<ContentToken>(`/api/artifacts/${artifact.id}/content-token`, { version })
      .then((token) => {
        base.current = token.base;
        src.value = `${token.base}${path.split("/").map(encodeURIComponent).join("/")}`;
      })
      .catch((failure) => {
        error.value = message(failure, "Live previews aren't available.");
      });
  }, [artifact.id, version, path, src, error]);

  // Before paint: a cached page can run and post while a plain effect is still waiting, and a request
  // nobody heard is never answered.
  useLayoutEffect(() => {
    if (!iframe.current || !src.value) return;
    return startBridge({
      iframe: iframe.current,
      artifactId: artifact.id,
      canWrite: artifact.permissions.comment,
      onUse: (scope) => handlers.current.onUse?.(scope),
      onAnchor: (message) => handlers.current.onAnchor?.(message),
      onLink: (href) => follow.current(href),
    });
  }, [src.value, artifact.id, artifact.permissions.comment]);

  if (error.value) return <p class="err">{error.value}</p>;
  if (!src.value) return null;
  return (
    <>
      <iframe
        ref={iframe}
        onLoad={(event) => events.onFrameLoad?.(event.currentTarget)}
        class="live"
        title="Live preview"
        sandbox="allow-scripts"
        allow="fullscreen"
        referrerpolicy="no-referrer"
        src={src.value}
        style={{ width: width ? `${width}px` : "100%", height: height ? `${height}px` : "100%" }}
      />
      {blocked.value && (
        <a
          class="notice link-out"
          href={blocked.value}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => {
            blocked.value = null;
          }}
        >
          Open {hostOf(blocked.value)}
        </a>
      )}
    </>
  );
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
};

/** False when the browser refused: it only opens a tab for a click it counts as the person's own. */
function openTab(url: string) {
  if (url.startsWith("mailto:")) {
    location.href = url;
    return true;
  }
  const tab = window.open(url, "_blank");
  if (!tab) return false;
  // Asking for no opener up front hides whether the tab opened at all, so it is cut here instead.
  tab.opener = null;
  return true;
}

/** Starts a download without leaving the page: the server sends a stored file as an attachment. */
function saveFile(url: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
}

/** Where a frame's saves go, once it first saves or reads. */
export function SavedNotice({ scope }: { scope: DataScope | null }) {
  if (!scope) return null;
  return (
    <div class="notice">
      {scope === "shared" ? "Saved for everyone" : "Saved for you"}. Its author can see what's saved.
    </div>
  );
}
