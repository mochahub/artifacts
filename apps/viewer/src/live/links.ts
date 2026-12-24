import { safeNext } from "../paths.ts";

/** What the viewer does with a link someone followed inside a free-form page. */
export type LinkAction =
  /** Another page of this artifact: the viewer opens it, so the address, comments and Back follow. */
  | { kind: "page"; key: string; hash: string }
  /** Another file of this artifact that is no page of its own: the frame opens it itself. */
  | { kind: "frame"; href: string }
  /** A file in an artifact's file store: saved, whatever its type. */
  | { kind: "download"; url: string }
  /** Somewhere else in the viewer, such as another artifact. */
  | { kind: "route"; path: string }
  /** Another site, in a new tab. */
  | { kind: "open"; url: string }
  | { kind: "refuse" };

export type LinkContext = {
  /** The address this frame's files load under, ending in "/". */
  base: string;
  /** The viewer's own origin. */
  origin: string;
  /** The page being shown, and every page of the version it belongs to. */
  current: string;
  pages: readonly { key: string; path: string | null }[];
};

/**
 * Where a page may not send anyone: the rest of the API, the content host's own paths, and the screens
 * that act on arrival or on an account (a share link redeems itself, an invite joins, a reset resets).
 */
const NOT_A_PLACE = /^\/(api|t|_a|s|join|reset|device|sign-in|settings|inbox|wikis)(\/|$)/;

const STORED_FILE = /^\/api\/artifacts\/[^/]+\/files\/(shared|me)\/[^?#]+/;

/**
 * The address that saves a stored file, or null when the path isn't one. Without it a video or a
 * picture opens in the tab instead, and takes the viewer's place.
 */
export function downloadHref(path: string): string | null {
  const [, pathname = "", search = ""] = /^([^?#]*)(\?[^#]*)?/.exec(path) ?? [];
  if (!STORED_FILE.test(pathname)) return null;
  const query = new URLSearchParams(search);
  query.set("download", "1");
  return `${pathname}?${query}`;
}

/**
 * A page links with plain addresses, so each one is read where the frame resolved it. A path under the
 * frame's own files names one of the artifact's pages, by its file or by its id, or just another file.
 * A path from the site root can't mean the content host, which serves nothing else, so it means the
 * viewer: a stored file to download, or a place to go. Everything else is another site.
 */
export function resolveLink(href: string, { base, origin, current, pages }: LinkContext): LinkAction {
  let url: URL;
  let content: URL;
  try {
    url = new URL(href);
    content = new URL(base);
  } catch {
    return { kind: "refuse" };
  }
  if (url.protocol === "mailto:") return { kind: "open", url: url.href };
  if (url.protocol !== "http:" && url.protocol !== "https:") return { kind: "refuse" };

  if (url.origin === content.origin && url.pathname.startsWith(content.pathname)) {
    let path: string;
    try {
      path = decodeURIComponent(url.pathname.slice(content.pathname.length));
    } catch {
      return { kind: "refuse" };
    }
    const file = pages.find((entry) => entry.path === path);
    const page = file ?? pages.find((entry) => entry.key === path);
    if (!page) return { kind: "frame", href: url.href };
    if (page.key !== current) return { kind: "page", key: page.key, hash: url.hash };
    // The page already shown. Named by its id there is no such file, so the frame gets the one it is.
    if (file) return { kind: "frame", href: url.href };
    if (page.path === null) return { kind: "refuse" };
    return {
      kind: "frame",
      href: `${base}${page.path.split("/").map(encodeURIComponent).join("/")}${url.hash}`,
    };
  }

  if (url.origin === content.origin || url.origin === origin) {
    const path = `${url.pathname}${url.search}${url.hash}`;
    const stored = downloadHref(`${url.pathname}${url.search}`);
    if (stored) return { kind: "download", url: stored };
    if (NOT_A_PLACE.test(url.pathname) || safeNext(path) !== path) return { kind: "refuse" };
    return { kind: "route", path };
  }

  return { kind: "open", url: url.href };
}

/** Two links out of the artifact can't be followed closer together than this: a press is one of them. */
const FOLLOW_GAP_MS = 400;
/** The longest a browser goes on counting a press. */
const ACTIVATION_MS = 5_000;

/**
 * Whether a link the page handed over is one a person pressed there. The browser counts a press on the
 * viewer's own buttons too, so for as long as one of those could be what it is counting, a link that
 * leaves the artifact is only offered. A page beside this one is still inside it, and opens as before.
 */
export function pressedThere(
  kind: LinkAction["kind"],
  { active, now, ownPress, followed }: { active: boolean; now: number; ownPress: number; followed: number },
) {
  if (!active || kind === "page") return active;
  return now - ownPress > ACTIVATION_MS && now - followed > FOLLOW_GAP_MS;
}

/** What a link the viewer will carry out looks like to a person: somewhere to go, with words for it. */
export type Press = { href: string; label: string; outside?: true; download?: true };

/** The press an action stands for, or null when it is the frame's own business or refused. */
export function pressFor(
  action: LinkAction,
  page: (key: string) => { href: string; title: string },
): Press | null {
  switch (action.kind) {
    case "page": {
      const { href, title } = page(action.key);
      return { href: `${href}${action.hash}`, label: `Open ${title}` };
    }
    case "route":
      return { href: action.path, label: `Open ${action.path.split(/[?#]/)[0]}` };
    case "download": {
      const name = (action.url.split("?")[0] as string).split("/").at(-1) as string;
      let shown = name;
      try {
        shown = decodeURIComponent(name);
      } catch {}
      return { href: action.url, label: `Download ${shown}`, download: true };
    }
    case "open": {
      const url = new URL(action.url);
      return { href: action.url, label: `Open ${url.host || url.pathname}`, outside: true };
    }
    default:
      return null;
  }
}
