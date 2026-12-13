import type { Home as HomeData, ProjectRow } from "@artifacts/schema";
import { PanelLeft } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useRef } from "preact/hooks";
import { useLocation } from "preact-iso";
import { initials } from "../format.ts";
import { type Remote, usePoll } from "../poll.ts";
import { railCollapsed, railWidth, setRailCollapsed } from "../rail.ts";
import { Rail, TABS } from "./rail.tsx";

/** Tab bar on phones, a left rail on desktop (boards 01 and 04) that can be resized or hidden. */
export function Shell({
  children,
  wide,
}: {
  children: ComponentChildren | ((home: Remote<HomeData>, projects: ProjectRow[]) => ComponentChildren);
  wide?: boolean;
}) {
  const { path } = useLocation();
  const home = usePoll<HomeData>("/api/home", 60_000);
  const projects = usePoll<ProjectRow[]>("/api/projects", 60_000);
  const spaces = projects.data.value ?? [];
  const waiting = home.data.value?.waiting.length ?? 0;
  const collapsed = railCollapsed.value;
  const app = useRef<HTMLDivElement>(null);
  const hide = useRef<HTMLButtonElement>(null);
  const show = useRef<HTMLButtonElement>(null);
  // The button pressed disappears with the rail, so focus moves to the one that brings it back.
  const toggle = (collapse: boolean) => {
    setRailCollapsed(collapse);
    requestAnimationFrame(() => (collapse ? show : hide).current?.focus());
  };
  return (
    <div
      class="app"
      ref={app}
      data-rail={collapsed ? "collapsed" : "open"}
      style={{ "--rail-w": `${railWidth.value}px` }}
    >
      <Rail spaces={spaces} path={path} app={app} hideRef={hide} onHide={() => toggle(true)} />
      {collapsed && (
        <button
          type="button"
          class="rail-toggle rail-show"
          ref={show}
          aria-controls="rail"
          aria-expanded="false"
          aria-label="Show sidebar"
          title="Show sidebar"
          onClick={() => toggle(false)}
        >
          <PanelLeft />
        </button>
      )}
      <main class={`main${wide ? " wide" : ""}`}>
        {typeof children === "function" ? children(home, spaces) : children}
      </main>
      <nav class="tabbar" aria-label="Main">
        {TABS.map(({ href, label, Icon }) => (
          <a class="tab" href={href} key={href} aria-current={path === href ? "page" : undefined}>
            <Icon />
            {label}
            {href === "/" && waiting > 0 && <b class="count">{waiting}</b>}
          </a>
        ))}
      </nav>
    </div>
  );
}

export const ProjectTile = ({ name }: { name: string }) => <span class="kind">{initials(name)}</span>;
