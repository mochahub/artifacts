import type { Artifact, DataScope, VersionPage } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { useLocation } from "preact-iso";
import { ApiFailure, isMissing } from "../api.ts";
import { LoadFailed } from "../components/placeholder.tsx";
import { ownPress } from "../own-press.ts";
import { pageHref } from "../paths.ts";
import { type AnchorMessage, startBridge } from "./bridge.ts";
import { type Press, pressedThere, pressFor, resolveLink } from "./links.ts";
import type { FrameBase } from "./token.ts";
import { askBase, baseFor, dropBase } from "./warm.ts";

type Props = {
  artifact: Artifact;
  version: number;
  path: string;
  /** The page this frame shows and the pages beside it, so a link to one of them opens it here. */
  page?: string;
  pages?: readonly VersionPage[];
  /** The version in the address, when it isn't simply the latest: links between pages stay in it. */
  pinned?: number | null;
  width?: number;
  height?: number;
  onUse?(scope: DataScope): void;
  onAnchor?(message: AnchorMessage): void;
  onFrameLoad?(iframe: HTMLIFrameElement): void;
};

/**
 * A live page in its sandbox: only allow-scripts, never allow-same-origin (04).
 *
 * The frame is kept while `path` changes: it navigates to the next page under the same base. The address
 * is the viewer's to change, so a link, Back, Forward and the menu all arrive here as a new `path`, and
 * the frame follows it with `location.replace`. That is why a link between pages isn't answered with
 * `link.go`: the frame would navigate by itself and leave a second entry in the tab's history beside the
 * viewer's own, and Back would need two presses.
 */
export function LiveFrame({ artifact, version, path, page, pages, pinned, width, height, ...events }: Props) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const src = useSignal<string | null>(null);
  /** Words from the server when asking again can't help, or "" when it can. */
  const error = useSignal<string | null>(null);
  const attempt = useSignal(0);
  const offer = useSignal<Press | null>(null);
  const { route } = useLocation();
  // Keep the bridge attached while its handlers change.
  const handlers = useRef(events);
  handlers.current = events;
  const base = useRef<FrameBase | null>(null);
  /** Sent to another page that hasn't loaded yet: what is on screen is still the page before. */
  const moving = useRef(false);
  const followed = useRef(Number.NEGATIVE_INFINITY);

  /** The page owns its navigation (08): the viewer only carries out what a link there names. */
  const follow = useRef((_href: string): string | undefined => undefined);
  follow.current = (href) => {
    if (!base.current) return undefined;
    const action = resolveLink(href, {
      base: base.current.url,
      origin: location.origin,
      current: page ?? "",
      pages: (pages ?? []).map((entry) => ({
        key: entry.key,
        path: entry.kind === "prototype" ? (entry.meta.livePath ?? null) : null,
      })),
    });
    // A second press on the link just followed, before its page is here, would send the frame there again.
    if (action.kind === "frame") return moving.current ? undefined : action.href;
    const press = pressFor(action, (key) => ({
      href: pageHref(artifact, key, pinned),
      title: pages?.find((entry) => entry.key === key)?.title ?? key,
    }));
    if (!press) return undefined;
    // Only a press counts. A page can say "link" whenever it likes, so one it sends with nobody
    // pressing moves nobody: it becomes a link the person can press. So does one right behind another
    // when it leaves the artifact (a tab, a download, another place in the viewer): a press is one of
    // those. A page beside this one only moves the frame, so those follow as fast as they are pressed.
    const now = performance.now();
    const active = navigator.userActivation?.isActive ?? true;
    const pressed = pressedThere(action.kind, {
      active,
      now,
      ownPress: ownPress(),
      followed: followed.current,
    });
    followed.current = now;
    if (!pressed) offer.value = press;
    else if (press.download) saveFile(press.href);
    else if (!press.outside) route(press.href);
    // A browser that won't open a tab for a click it didn't see gets the same link to press.
    else if (!openTab(press.href)) offer.value = press;
    return undefined;
  };
  useEffect(() => {
    if (!offer.value) return;
    const timer = setTimeout(() => {
      offer.value = null;
    }, OFFER_MS);
    return () => clearTimeout(timer);
  }, [offer.value]);

  useEffect(() => {
    let current = true;
    error.value = null;
    offer.value = null;
    const open = ({ url }: FrameBase) => {
      // A link to another page can name a place on it, and so can the address someone was sent.
      const at = page && !location.hash.startsWith("#frame=") ? location.hash : "";
      const href = `${url}${path.split("/").map(encodeURIComponent).join("/")}${at}`;
      const frame = iframe.current?.contentWindow;
      if (!frame) {
        src.value = href;
        return;
      }
      // `src` keeps the first address: changing it would add an entry to the tab's history.
      moving.current = true;
      frame.location.replace(href);
    };
    const known = baseFor(artifact.id, version);
    if (known) {
      base.current = known;
      open(known);
    } else
      askBase(artifact.id, version).then(
        (asked) => {
          if (!current) return;
          base.current = asked;
          open(asked);
        },
        (failure) => {
          if (!current) return;
          src.value = null;
          // 409: this server has no address to show pages from.
          error.value =
            isMissing(failure) || (failure instanceof ApiFailure && failure.status === 409)
              ? (failure as ApiFailure).message
              : "";
        },
      );
    return () => {
      current = false;
    };
  }, [artifact.id, version, path, src, error, offer, page, attempt.value]);
  useEffect(() => () => dropBase(base.current), []);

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

  if (error.value !== null)
    return (
      <div class="live-failed">
        {error.value ? (
          <p class="empty">{error.value}</p>
        ) : (
          <LoadFailed
            retry={() => {
              attempt.value += 1;
            }}
          />
        )}
      </div>
    );
  if (!src.value) return null;
  return (
    <>
      <iframe
        ref={iframe}
        onLoad={(event) => {
          moving.current = false;
          events.onFrameLoad?.(event.currentTarget);
        }}
        class="live"
        title="Live preview"
        sandbox="allow-scripts"
        allow="fullscreen; local-network"
        referrerpolicy="no-referrer"
        src={src.value}
        style={{ width: width ? `${width}px` : "100%", height: height ? `${height}px` : "100%" }}
      />
      {offer.value && (
        <a
          class="notice link-out"
          href={offer.value.href}
          {...(offer.value.outside ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          {...(offer.value.download ? { download: "" } : {})}
          onClick={() => {
            offer.value = null;
          }}
        >
          {offer.value.label}
        </a>
      )}
    </>
  );
}

const OFFER_MS = 10_000;
/** Long enough to read one line twice. */
const NOTICE_MS = 6_000;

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

/**
 * Where a frame's saves go, told when it first saves or reads. Then it goes: it lies over the foot of the
 * page, where many a page keeps its own buttons. A page that uses both kinds is told the wider one, and a
 * page that keeps reading isn't told again.
 */
export function SavedNotice({ scope }: { scope: DataScope | null }) {
  const showing = useSignal<DataScope | null>(null);
  const told = useRef<DataScope | null>(null);
  useEffect(() => {
    if (scope && (told.current === "shared" || told.current === scope)) return;
    told.current = scope;
    showing.value = scope;
  }, [scope, showing]);
  useEffect(() => {
    if (!showing.value) return;
    const timer = setTimeout(() => {
      showing.value = null;
    }, NOTICE_MS);
    return () => clearTimeout(timer);
  }, [showing.value, showing]);
  if (!showing.value) return null;
  return (
    <div class="notice">
      {showing.value === "shared" ? "Saved for everyone" : "Saved for you"}. Its author can see what's saved.
    </div>
  );
}
