/** A line of selected text, in the window's coordinates. */
export type Line = { left: number; top: number; width: number; height: number };
export type Lines = { first: Line; last: Line };
/** What the page has of the window: under the bar, and beside the rail. */
export type PageEdges = { left: number; top: number; right: number };
export type Placement = { above: boolean; left: number; top: number };

const GAP = 8;
const EDGE = 12;

/**
 * Where Comment goes for selected text. With a mouse, just above the first selected line, centred on it,
 * unless that would leave the page: then below the last line. On a touch screen always below the
 * selection, because the system's own menu (Copy, Look Up) opens above it there.
 */
export function placeSelectionButton(
  { first, last }: Lines,
  size: { width: number; height: number },
  { page, touch }: { page: PageEdges; touch: boolean },
): Placement {
  const above = !touch && first.top - GAP - size.height >= page.top + EDGE;
  const line = above ? first : last;
  const left = touch ? Math.min(first.left, last.left) : line.left + line.width / 2 - size.width / 2;
  return {
    above,
    left: Math.max(page.left + EDGE, Math.min(left, page.right - size.width - EDGE)),
    top: above ? first.top - GAP - size.height : last.top + last.height + (touch ? 54 : GAP),
  };
}

/** The first and last lines of a range with words on them, skipping the empty box at a line's end. */
export function rangeLines(range: Range): Lines | null {
  const lines = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
  const first = lines[0];
  const last = lines.at(-1);
  return first && last ? { first, last } : null;
}
