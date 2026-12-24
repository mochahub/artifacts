import type { VersionPage } from "@artifacts/schema";
import { lazyView } from "../components/lazy-view.tsx";

/** What draws each kind of page, in a chunk of its own. */
export const PrototypeView = lazyView(() => import("../live/prototype.tsx").then((m) => m.PrototypeView));
export const CanvasView = lazyView(() => import("../canvas/view.tsx").then((m) => m.CanvasView));
export const ArticleView = lazyView(() => import("../article/view.tsx").then((m) => m.ArticleView));
export const GalleryView = lazyView(() => import("../gallery/view.tsx").then((m) => m.GalleryView));

export const viewOf = (kind: VersionPage["kind"]) =>
  kind === "prototype"
    ? PrototypeView
    : kind === "gallery"
      ? GalleryView
      : kind === "article"
        ? ArticleView
        : CanvasView;
