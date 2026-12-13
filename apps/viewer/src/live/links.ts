import { safeNext } from "../paths.ts";

/** What the viewer does with a link someone followed inside a free-form page. */
export type LinkAction =
  /** Another page of this artifact: the viewer opens it, so the address, comments and Back follow. */
  | { kind: "page"; key: string }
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
    const page = pages.find((entry) => entry.path === path) ?? pages.find((entry) => entry.key === path);
    if (!page) return { kind: "frame", href: url.href };
    return page.key === current ? { kind: "frame", href: url.href } : { kind: "page", key: page.key };
  }

  if (url.origin === content.origin || url.origin === origin) {
    const path = `${url.pathname}${url.search}${url.hash}`;
    const stored = downloadHref(`${url.pathname}${url.search}`);
    if (stored) return { kind: "download", url: stored };
    // Nothing else under /api is a place to send someone, and neither are the content host's own paths.
    if (/^\/(api|t|_a)(\/|$)/.test(url.pathname) || safeNext(path) !== path) return { kind: "refuse" };
    return { kind: "route", path };
  }

  return { kind: "open", url: url.href };
}
