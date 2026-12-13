import type { Artifact } from "@artifacts/schema";

/**
 * Whether More lists an artifact's pages. A free-form page links to its siblings itself (08, "Links"), so
 * an artifact made only of those gets no list from the viewer. A canvas or a gallery can't hold a link,
 * so one page of the viewer's own kinds is enough to need the list.
 */
export const listsPages = (pages: readonly Pick<Artifact["pages"][number], "kind">[]) =>
  pages.length > 1 && pages.some((page) => page.kind !== "prototype");
