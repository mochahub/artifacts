import { Ellipsis } from "lucide-preact";
import type { ComponentType } from "preact";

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

/**
 * The one piece of viewer chrome on every page: a small solid button in the corner, with everything else
 * in the sheet it opens, so the work fills the window and nothing sits over its own navigation.
 */
export function CornerButton({ title, open, onClick }: { title: string; open: number; onClick(): void }) {
  return (
    <button
      type="button"
      class="corner"
      aria-label="More"
      aria-haspopup="dialog"
      title={title}
      onClick={onClick}
    >
      <Ellipsis />
      {open > 0 && <b class="count">{open}</b>}
    </button>
  );
}
