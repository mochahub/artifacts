import type { Home as HomeData, ProjectRow } from "@artifacts/schema";
import { BookOpen, Folder, House, Inbox, Search } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useLocation } from "preact-iso";
import { initials } from "../format.ts";
import { artifactHref, projectHref } from "../paths.ts";
import { type Remote, usePoll } from "../poll.ts";
import { meta } from "../session.ts";
import { OrgLogo } from "./identity-image.tsx";

import { SpaceTree } from "./space-tree.tsx";
import { starred } from "./starred.ts";
import { ThemeSwitcher } from "./theme-switcher.tsx";

const TABS = [
  { href: "/", label: "Home", Icon: House },
  { href: "/projects", label: "Library", Icon: Folder },
  { href: "/activity", label: "Inbox", Icon: Inbox },
  { href: "/search", label: "Search", Icon: Search },
];

/** Tab bar on phones, a left rail on desktop (boards 01 and 04). */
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
  return (
    <div class="app">
      <aside class="rail">
        <nav class="rail-scroll" aria-label="Main">
          <div class="brand">
            <OrgLogo />
            {meta.value?.orgName}
          </div>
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
      </aside>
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
