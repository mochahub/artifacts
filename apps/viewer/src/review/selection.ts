/** A line of selected text, in the window's coordinates. */
export type Line = { left: number; top: number; width: number; height: number };
export type Lines = { first: Line; last: Line };
export type Placement = { above: boolean; left: number; top: number };

const GAP = 8;
const EDGE = 12;
/** What the floating breadcrumb covers at the top of the window. */
const TOP = 64;

/**
 * Where Comment goes for selected text. With a mouse, just above the first selected line, centred on it,
 * unless that would be under the breadcrumb: then below the last line. On a touch screen always below the
 * selection, because the system's own menu (Copy, Look Up) opens above it there.
 */
export function placeSelectionButton(
  { first, last }: Lines,
  size: { width: number; height: number },
  window: { width: number; touch: boolean },
): Placement {
  const above = !window.touch && first.top - GAP - size.height >= TOP;
  const line = above ? first : last;
  const left = window.touch ? Math.min(first.left, last.left) : line.left + line.width / 2 - size.width / 2;
  return {
    above,
    left: Math.max(EDGE, Math.min(left, window.width - size.width - EDGE)),
    top: above ? first.top - GAP - size.height : last.top + last.height + (window.touch ? 54 : GAP),
  };
}

/** The first and last lines of a range with words on them, skipping the empty box at a line's end. */
export function rangeLines(range: Range): Lines | null {
  const lines = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
  const first = lines[0];
  const last = lines.at(-1);
  return first && last ? { first, last } : null;
}
