import { expect, test } from "bun:test";
import { frameSelection, inFrame } from "./frame-selection.ts";

const first = { left: 290, top: 300, width: 600, height: 24 };
const last = { left: 20, top: 340, width: 200, height: 24 };

test("reads a selection in the frame into window coordinates, with the frame point to anchor it to", () => {
  expect(
    frameSelection(
      { kind: "anchor.select", first, last, exact: "a proven par" },
      { left: 100, top: 50, height: 800 },
    ),
  ).toEqual({
    first: { left: 390, top: 350, width: 600, height: 24 },
    last: { left: 120, top: 390, width: 200, height: 24 },
    exact: "a proven par",
    at: { x: 590, y: 312 },
  });
});

test("nothing selected, blank or malformed reads as no selection", () => {
  const offset = { left: 0, top: 0, height: 800 };
  expect(frameSelection({ kind: "anchor.select" }, offset)).toBeNull();
  expect(frameSelection({ kind: "anchor.select", first, last, exact: "  " }, offset)).toBeNull();
  expect(
    frameSelection({ kind: "anchor.select", first: { ...first, top: "9" }, last, exact: "x" }, offset),
  ).toBeNull();
  expect(frameSelection({ kind: "anchor.select", first, last: null, exact: "x" }, offset)).toBeNull();
});

test("anchors to a line the frame can see: the last when the first has scrolled off the top", () => {
  const frame = { left: 0, top: 0, height: 800 };
  const above = { ...first, top: -60 };
  expect(frameSelection({ kind: "anchor.select", first: above, last, exact: "x" }, frame)?.at).toEqual({
    x: 120,
    y: 352,
  });
  // Both off the screen, a long selection around it: the middle of the screen, on the first line's column.
  const below = { ...last, top: 900 };
  expect(frameSelection({ kind: "anchor.select", first: above, last: below, exact: "x" }, frame)?.at).toEqual(
    {
      x: 590,
      y: 400,
    },
  );
});

test("a point is in the frame from its first pixel up to its size, whatever the window's is", () => {
  const frame = { width: 1140, height: 856 };
  expect(inFrame({ x: 0, y: 0 }, frame)).toBe(true);
  expect(inFrame({ x: 1139, y: 855 }, frame)).toBe(true);
  expect(inFrame({ x: 1140, y: 400 }, frame)).toBe(false);
  expect(inFrame({ x: 400, y: 856 }, frame)).toBe(false);
  expect(inFrame({ x: -1, y: 400 }, frame)).toBe(false);
});
