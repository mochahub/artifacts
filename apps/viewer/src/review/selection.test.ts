import { expect, test } from "bun:test";
import { placeSelectionButton } from "./selection.ts";

const line = (left: number, top: number, width = 400) => ({ left, top, width, height: 24 });
const size = { width: 120, height: 44 };
const mouse = { width: 1440, touch: false };
const touch = { width: 390, touch: true };

test("with a mouse it sits just above the first selected line, centred on it", () => {
  // From the screenshot: the selection starts mid-line and runs onto the next one.
  const first = line(290, 300, 1150);
  expect(placeSelectionButton({ first, last: line(20, 340, 580) }, size, mouse)).toEqual({
    above: true,
    left: 290 + 1150 / 2 - 60,
    top: 300 - 8 - 44,
  });
});

test("with a mouse it goes below the last line when the breadcrumb is above the first", () => {
  expect(placeSelectionButton({ first: line(200, 80), last: line(20, 120) }, size, mouse)).toEqual({
    above: false,
    left: 20 + 200 - 60,
    top: 120 + 24 + 8,
  });
});

test("it stays on the screen beside a selection at either edge", () => {
  expect(placeSelectionButton({ first: line(0, 300, 20), last: line(0, 300, 20) }, size, mouse).left).toBe(
    12,
  );
  expect(
    placeSelectionButton({ first: line(1400, 300, 40), last: line(1400, 300, 40) }, size, mouse).left,
  ).toBe(1440 - 120 - 12);
});

test("on a touch screen it stays below the selection, clear of the system's menu above it", () => {
  expect(placeSelectionButton({ first: line(120, 300), last: line(16, 340) }, size, touch)).toEqual({
    above: false,
    left: 16,
    top: 340 + 24 + 54,
  });
});
