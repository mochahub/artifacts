import type { Artifact } from "@artifacts/schema";
import { AppWindow, FileText, Images } from "lucide-preact";
import { useEffect, useRef } from "preact/hooks";
import { artifactHref } from "../paths.ts";
import "./artifact-pages.css";

function PageIcon({ kind }: { kind: Artifact["pages"][number]["kind"] }) {
  if (kind === "article") return <FileText />;
  if (kind === "prototype") return <AppWindow />;
  return <Images />;
}

/**
 * The artifact's pages, shown directly in the content area whenever an artifact has more than one.
 * Uses a sticky tab strip on reading pages (`bar`) and a frosted floating bar on full-bleed surfaces (`float`).
 */
export function ArtifactPages({
  artifact,
  current,
  variant = "bar",
  onCanvas = false,
  hasActions = false,
}: {
  artifact: Artifact;
  current: string;
  variant?: "bar" | "float";
  /** Over a canvas or gallery, which stays dark whatever the theme. */
  onCanvas?: boolean;
  /** Leaves room beside bottom-right contextual actions (Done / Edit) on full-bleed pages. */
  hasActions?: boolean;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    active?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [artifact.id, current]);

  if (artifact.pages.length <= 1) return null;

  const groups = new Map<string | null, Artifact["pages"]>();
  for (const page of artifact.pages) groups.set(page.group, [...(groups.get(page.group) ?? []), page]);
  const entries = [...groups.entries()];

  return (
    <nav
      class={`artifact-pages artifact-pages--${variant}${onCanvas ? " on-canvas" : ""}${hasActions ? " artifact-pages--has-actions" : ""}`}
      aria-label="Pages"
    >
      <div
        class="artifact-pages-list"
        ref={listRef}
        onWheel={(event) => {
          const el = event.currentTarget;
          if (el.scrollWidth <= el.clientWidth) return;
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
            el.scrollLeft += event.deltaY;
            event.preventDefault();
          }
        }}
      >
        {entries.map(([group, pages], groupIndex) => (
          <div class="artifact-pages-group" key={group ?? "__ungrouped"}>
            {groupIndex > 0 && <span class="artifact-pages-sep" aria-hidden="true" />}
            {group && <span class="artifact-pages-label">{group}</span>}
            {pages.map((page) => (
              <a
                class="artifact-page"
                href={artifactHref(artifact, page.key)}
                aria-current={page.key === current ? "page" : undefined}
                key={page.key}
              >
                <span class="artifact-page-icon" aria-hidden="true">
                  <PageIcon kind={page.kind} />
                </span>
                <span class="artifact-page-title">{page.title ?? page.key}</span>
                {page.changed && <span class="dot" title="Changed" />}
                {page.open > 0 && <b class="count">{page.open}</b>}
              </a>
            ))}
          </div>
        ))}
      </div>
    </nav>
  );
}
