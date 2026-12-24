export type Place = {
  project: string;
  slug: string;
  /** Null at the artifact's own address, which opens one of its pages. */
  page: string | null;
  pinned: number | null;
};

/** First parts of addresses that belong to the viewer itself (main.tsx). */
const OWN = new Set(["settings", "wikis", "inbox", "device", "s", "join", "reset"]);

/** The page of an artifact an address names, or null for every other screen. */
export function placeOf(path: string, query: Record<string, string>): Place | null {
  let parts: string[];
  try {
    parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const [project, slug, ...rest] = parts;
  if (!project || !slug || OWN.has(project) || rest[0] === "compare") return null;
  const versioned = rest[0] === "v" && rest.length > 1;
  const [page, extra] = versioned ? rest.slice(2) : rest;
  if (extra) return null;
  return { project, slug, page: page ?? null, pinned: Number(versioned ? rest[1] : query.v) || null };
}

export const samePlace = (a: Place | null, b: Place | null) =>
  !!a && !!b && a.project === b.project && a.slug === b.slug && a.page === b.page && a.pinned === b.pinned;
