import { signal } from "@preact/signals";
import { Ellipsis } from "lucide-preact";
import type { ComponentChildren, ComponentType } from "preact";
import { createPortal } from "preact/compat";
import { useDesktop } from "./desktop.ts";

/** A page's own tool in its More menu: Contents, Frames, Reading settings and the like. */
export type PageTool = {
  label: string;
  Icon: ComponentType;
  onClick(): void;
  /** A tool that stays on, such as Changes: shown as on while it is. */
  pressed?: boolean;
  count?: number;
};

/** What a page puts in its More menu beside the artifact's own rows. */
export type PageMenu = {
  tools?: PageTool[];
  onComment?(): void;
  onComments?(): void;
};

/** The place in the bar for More, while there is a bar (artifact-shell.tsx). */
export const moreSlot = signal<HTMLElement | null>(null);
/** The place before it, for the one thing a page asks its reader to do. */
export const actionSlot = signal<HTMLElement | null>(null);

/** A page's own button in the bar, such as Edit. Nothing floats over the page. */
export const BarAction = ({ children }: { children: ComponentChildren }) =>
  actionSlot.value ? createPortal(children, actionSlot.value) : null;

/**
 * Opens the artifact's menu or touch sheet. The page showing owns what the menu holds, so the page
 * renders this button; it appears at the end of the bar.
 */
export function MoreButton({
  title,
  open,
  onClick,
}: {
  title: string;
  open: number;
  onClick(anchor: HTMLButtonElement): void;
}) {
  const desktop = useDesktop();
  if (!moreSlot.value) return null;
  return createPortal(
    <button
      type="button"
      class="bar-btn"
      aria-label="More"
      aria-haspopup={desktop ? "menu" : "dialog"}
      title={title}
      onClick={(event) => onClick(event.currentTarget)}
    >
      <Ellipsis />
      {open > 0 && <b class="count">{open}</b>}
    </button>,
    moreSlot.value,
  );
}
