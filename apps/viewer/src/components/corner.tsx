import { Ellipsis } from "lucide-preact";
import type { ComponentType } from "preact";
import { useDesktop } from "./desktop.ts";

/** A page's own tool in its corner sheet: Contents, Frames, Reading settings and the like. */
export type PageTool = {
  label: string;
  Icon: ComponentType;
  onClick(): void;
  /** A tool that stays on, such as Changes: shown as on while it is. */
  pressed?: boolean;
  count?: number;
};

/** What a page puts in its corner sheet beside the artifact's own rows. */
export type PageMenu = {
  tools?: PageTool[];
  onComment?(): void;
  onComments?(): void;
};

/** Opens the artifact's menu or touch sheet from the corner of the page. */
export function CornerButton({
  title,
  open,
  onClick,
}: {
  title: string;
  open: number;
  onClick(anchor: HTMLButtonElement): void;
}) {
  const desktop = useDesktop();
  return (
    <button
      type="button"
      class="corner"
      aria-label="More"
      aria-haspopup={desktop ? "menu" : "dialog"}
      title={title}
      onClick={(event) => onClick(event.currentTarget)}
    >
      <Ellipsis />
      {open > 0 && <b class="count">{open}</b>}
    </button>
  );
}
