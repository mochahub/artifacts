import type { Line, Lines } from "../review/selection.ts";
import type { AnchorMessage } from "./bridge.ts";
import type { Point } from "./pins.tsx";

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/** Text selected in the frame: its lines in the window, and the point in the frame to anchor it to. */
export type FrameSelection = Lines & { at: Point; exact: string };

const isLine = (value: unknown): value is Line => {
  const line = value as Partial<Line> | null;
  return !!line && finite(line.left) && finite(line.top) && finite(line.width) && finite(line.height);
};

/** Reads `anchor.select`. `frame` is where the frame sits in the window. */
export function frameSelection(
  { first, last, exact }: AnchorMessage,
  frame: { left: number; top: number; height: number },
): FrameSelection | null {
  if (!isLine(first) || !isLine(last) || typeof exact !== "string" || !exact.trim()) return null;
  const place = ({ left, top, width, height }: Line) => ({
    left: left + frame.left,
    top: top + frame.top,
    width,
    height,
  });
  // The frame can only name what's on its screen: the first line, else the last, else the middle.
  const middle = (line: Line) => line.top + line.height / 2;
  const seen = (line: Line) => middle(line) >= 0 && middle(line) < frame.height;
  const line = seen(first) ? first : seen(last) ? last : null;
  return {
    first: place(first),
    last: place(last),
    exact: exact.slice(0, 500),
    at: line
      ? { x: line.left + line.width / 2, y: middle(line) }
      : { x: first.left + first.width / 2, y: frame.height / 2 },
  };
}

/** Whether a point in the frame is on its screen. */
export const inFrame = ({ x, y }: Point, { width, height }: { width: number; height: number }) =>
  x >= 0 && x < width && y >= 0 && y < height;
