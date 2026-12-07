import { expect, test } from "bun:test";
import { frameSelection } from "./comment-mode.tsx";

const first = { left: 290, top: 300, width: 600, height: 24 };
const last = { left: 20, top: 340, width: 200, height: 24 };

test("reads a selection in the frame into window coordinates, with the frame point to anchor it to", () => {
  expect(
    frameSelection({ kind: "anchor.select", first, last, exact: "a proven par" }, { left: 100, top: 50 }),
  ).toEqual({
    first: { left: 390, top: 350, width: 600, height: 24 },
    last: { left: 120, top: 390, width: 200, height: 24 },
    exact: "a proven par",
    at: { x: 590, y: 312 },
  });
});

test("nothing selected, blank or malformed reads as no selection", () => {
  const offset = { left: 0, top: 0 };
  expect(frameSelection({ kind: "anchor.select" }, offset)).toBeNull();
  expect(frameSelection({ kind: "anchor.select", first, last, exact: "  " }, offset)).toBeNull();
  expect(
    frameSelection({ kind: "anchor.select", first: { ...first, top: "9" }, last, exact: "x" }, offset),
  ).toBeNull();
  expect(frameSelection({ kind: "anchor.select", first, last: null, exact: "x" }, offset)).toBeNull();
});
