import type { Artifact, ProjectRow } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { House, PanelLeft } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { projectHref } from "../paths.ts";
import { usePoll } from "../poll.ts";
import { railCollapsed, railWidth, setRailCollapsed } from "../rail.ts";
import { me } from "../session.ts";
import { useRailWidth } from "./desktop.ts";
import { actionSlot, moreSlot } from "./more-button.tsx";
import { noteSlot } from "./page-note.ts";
import { Rail } from "./rail.tsx";

/** One function each for good: a new one on every render would empty the slot and fill it again. */
const takeMoreSlot = (slot: HTMLElement | null) => {
  moreSlot.value = slot;
};
const takeActionSlot = (slot: HTMLElement | null) => {
  actionSlot.value = slot;
};
const takeNoteSlot = (slot: HTMLElement | null) => {
  noteSlot.value = slot;
};

/** What the bar names: the space, and the artifact once it's known which one this is. */
export type Place = { space: Pick<Artifact, "project" | "projectName">; title: string | null };

/**
 * Around every page of an artifact: a bar that is always there, the rail beside it (a drawer on a
 * phone), and the page in what is left. It stays mounted from page to page and from artifact to
 * artifact. Nothing in it sits over the page.
 *
 * Only a signed-in person gets the rail and the links: a guest can open this artifact and nothing else,
 * so they get its title and More, and nothing here asks the API for Home or the spaces.
 */
export function ArtifactShell({
  place,
  path,
  children,
}: {
  place: Place | null;
  /** The artifact's own address, which the rail marks as the current place. */
  path: string;
  children: ComponentChildren;
}) {
  const member = !!me.value;
  const beside = useRailWidth();
  const collapsed = railCollapsed.value;
  const drawer = useSignal(false);
  const app = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const shown = beside ? !collapsed : drawer.value;
  const projects = usePoll<ProjectRow[]>(member && shown ? "/api/projects" : null, 60_000);
  const spaces = projects.data.value ?? [];
  useEffect(() => {
    if (beside) drawer.value = false;
  }, [beside]);
  const closeDrawer = () => {
    drawer.value = false;
    // Safari doesn't focus a button it is tapped on, so the dialog can't know where focus goes back to.
    requestAnimationFrame(() => toggle.current?.focus({ preventScroll: true }));
  };
  const label = beside && !collapsed ? "Hide sidebar" : "Show sidebar";
  const space = place?.space.projectName ?? place?.space.project;
  return (
    <div
      class="app viewer"
      ref={app}
      data-rail={member ? (collapsed ? "collapsed" : "open") : undefined}
      style={{ "--rail-w": `${railWidth.value}px` }}
    >
      {member && beside && <Rail spaces={spaces} path={path} app={app} />}
      <div class="viewer-main">
        <div class="viewer-bar">
          {member && (
            <button
              type="button"
              class="bar-btn"
              ref={toggle}
              aria-controls={shown || beside ? "rail" : undefined}
              aria-expanded={shown}
              aria-label={label}
              title={label}
              onClick={() => {
                if (beside) setRailCollapsed(!collapsed);
                else drawer.value = true;
              }}
            >
              <PanelLeft />
            </button>
          )}
          <nav class="trail" aria-label="Artifact navigation">
            {member && (
              <div class="trail-up">
                <a href="/">
                  <House aria-hidden="true" />
                  <span class="trail-word">Home</span>
                </a>
                {place && (
                  <>
                    <Slash />
                    <a href={projectHref(place.space.project)}>{space}</a>
                  </>
                )}
              </div>
            )}
            {place?.title && (
              <div class="trail-here">
                {member && <Slash />}
                <span aria-current="page" title={place.title}>
                  {place.title}
                </span>
              </div>
            )}
          </nav>
          <div class="bar-action" ref={takeActionSlot} />
          <div class="bar-more" ref={takeMoreSlot} />
        </div>
        <div class="viewer-note" role="status" ref={takeNoteSlot} />
        <div class="page-area">{children}</div>
      </div>
      {member && !beside && drawer.value && (
        <Drawer onClose={closeDrawer}>
          <Rail spaces={spaces} path={path} onHide={closeDrawer} />
        </Drawer>
      )}
    </div>
  );
}

const Slash = () => (
  <span class="trail-sep" aria-hidden="true">
    /
  </span>
);

/** The rail on a phone: over the whole window, until it's dismissed or a link in it is followed. */
function Drawer({ onClose, children }: { onClose(): void; children: ComponentChildren }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    // On the drawer itself, as a sheet does: the first button in it would open with a ring around it.
    modal?.focus({ preventScroll: true });
    return () => modal?.close();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape triggers the native dialog's cancel event.
    <dialog
      ref={dialog}
      class="drawer"
      tabIndex={-1}
      aria-label="Sidebar"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        // The rail covers the dialog's own box, so a click on the dialog itself is one on the scrim.
        if (event.target === event.currentTarget || (event.target as Element).closest("a[href]")) onClose();
      }}
    >
      {children}
    </dialog>
  );
}
