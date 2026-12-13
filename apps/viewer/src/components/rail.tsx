import type { ProjectRow } from "@artifacts/schema";
import { BookOpen, Folder, House, Inbox, PanelLeft, Search } from "lucide-preact";
import type { Ref, RefObject } from "preact";
import { artifactHref, projectHref } from "../paths.ts";
import { clampWidth, RAIL_DEFAULT, RAIL_MAX, RAIL_MIN, RAIL_STEP, railWidth, setRailWidth } from "../rail.ts";
import { meta } from "../session.ts";
import { OrgLogo } from "./identity-image.tsx";
import { SpaceTree } from "./space-tree.tsx";
import { starred } from "./starred.ts";
import { ThemeSwitcher } from "./theme-switcher.tsx";

export const TABS = [
  { href: "/", label: "Home", Icon: House },
  { href: "/projects", label: "Library", Icon: Folder },
  { href: "/activity", label: "Inbox", Icon: Inbox },
  { href: "/search", label: "Search", Icon: Search },
];

/**
 * The sidebar: beside the lists (Shell) and beside an artifact's pages (ArtifactShell), where a phone
 * gets it in a drawer.
 */
export function Rail({
  spaces,
  path,
  app,
  hideRef,
  onHide,
}: {
  spaces: ProjectRow[];
  /** The address to mark as the current place. */
  path: string;
  /** The element that holds `--rail-w`, when the edge can be dragged: a drawer's can't. */
  app?: RefObject<HTMLDivElement | null>;
  hideRef?: Ref<HTMLButtonElement>;
  /** Puts a Hide button in the rail's head, where nothing outside the rail has one. */
  onHide?(): void;
}) {
  return (
    <aside class="rail" id="rail">
      <div class="rail-head">
        <div class="brand">
          <OrgLogo />
          <span class="brand-name">{meta.value?.orgName}</span>
        </div>
        {onHide && (
          <button
            type="button"
            class="rail-toggle"
            ref={hideRef}
            aria-controls="rail"
            aria-expanded="true"
            aria-label="Hide sidebar"
            title="Hide sidebar"
            onClick={onHide}
          >
            <PanelLeft />
          </button>
        )}
      </div>
      <nav class="rail-scroll" aria-label="Main">
        {TABS.filter(({ href }) => href !== "/projects").map(({ href, label, Icon }) => (
          <a href={href} key={href} aria-current={path === href ? "page" : undefined}>
            <Icon />
            {label}
          </a>
        ))}
        {starred.value.length > 0 && (
          <>
            <div class="rh">Starred</div>
            {starred.value.map((item) => (
              <a key={item.id} href={artifactHref(item)}>
                {item.title}
              </a>
            ))}
          </>
        )}
        <a href="/projects" class="rh" aria-current={path === "/projects" ? "page" : undefined}>
          Spaces
        </a>
        {spaces
          .filter((project) => project.kind !== "wiki")
          .map((project) => (
            <SpaceTree project={project} path={path} key={project.id} />
          ))}
        {spaces.some((project) => project.kind === "wiki") && <div class="rh">Wikis</div>}
        {spaces
          .filter((project) => project.kind === "wiki")
          .map((project) => (
            <a
              href={projectHref(project.slug)}
              key={project.id}
              aria-current={path === projectHref(project.slug) ? "page" : undefined}
            >
              <BookOpen /> {project.name}
            </a>
          ))}
      </nav>
      <div class="rail-foot">
        <ThemeSwitcher compact />
      </div>
      {app && <RailGrip app={app} />}
    </aside>
  );
}

/**
 * The rail's right edge. Drag it, or focus it and use the arrow keys, to change the rail's width;
 * double-click puts the width back. While dragging, the width goes straight onto the page and is only
 * remembered on release, so the rail's lists don't re-render on every move.
 */
function RailGrip({ app }: { app: RefObject<HTMLDivElement | null> }) {
  const width = railWidth.value;
  const onPointerDown = (event: PointerEvent) => {
    const root = app.current;
    const rail = root?.querySelector<HTMLElement>(".rail");
    if (!root || !rail || event.button !== 0) return;
    event.preventDefault();
    const grip = event.currentTarget as HTMLElement;
    const startX = event.clientX;
    const start = rail.getBoundingClientRect().width;
    let next = start;
    let moved = false;
    grip.setPointerCapture(event.pointerId);
    root.dataset.resizing = "";
    const move = (moveEvent: PointerEvent) => {
      const delta = moveEvent.clientX - startX;
      if (!moved && Math.abs(delta) < 3) return;
      moved = true;
      next = clampWidth(start + delta);
      root.style.setProperty("--rail-w", `${next}px`);
    };
    const end = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", end);
      grip.removeEventListener("pointercancel", end);
      delete root.dataset.resizing;
      if (moved) setRailWidth(next);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.shiftKey ? RAIL_STEP * 3 : RAIL_STEP;
    const next =
      event.key === "ArrowLeft"
        ? width - step
        : event.key === "ArrowRight"
          ? width + step
          : event.key === "Home"
            ? RAIL_MIN
            : event.key === "End"
              ? RAIL_MAX
              : null;
    if (next === null) return;
    event.preventDefault();
    setRailWidth(next);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable window splitter; <hr> can't take focus or keys.
    <div
      class="rail-grip"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-controls="rail"
      aria-label="Resize sidebar"
      aria-valuenow={width}
      aria-valuemin={RAIL_MIN}
      aria-valuemax={RAIL_MAX}
      title="Drag to resize, double-click to reset"
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDblClick={() => setRailWidth(RAIL_DEFAULT)}
    />
  );
}
