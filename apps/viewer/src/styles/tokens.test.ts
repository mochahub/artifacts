import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const css = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\/\*.*?\*\//gs, "");
const tokens = css("./tokens.css");
const board = css("../boards/board.css");

/** The custom properties a selector's first block sets. */
function block(source: string, selector: string): Record<string, string> {
  const start = source.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = source.slice(start, source.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]*);/g)].map((m) => [m[1], m[2]?.trim()]));
}

const root = block(tokens, ":root");
const side = (theme: "light" | "dark") =>
  Object.fromEntries(
    Object.entries(root).map(([name, value]) => {
      const pair = /^var\(--no-light, (.+?)\) var\(--no-dark, (.+)\)$/.exec(value);
      return [name, pair ? (theme === "light" ? pair[1] : pair[2]) : value];
    }),
  ) as Record<string, string>;

const surfaces: Record<string, Record<string, string>> = {};
for (const theme of ["light", "dark"] as const) {
  surfaces[theme] = side(theme);
  // Both keep their own colours whatever the theme, so what they don't set comes from either one.
  surfaces[`on a canvas, ${theme}`] = { ...side(theme), ...block(tokens, ".on-canvas") };
  surfaces[`on a whiteboard, ${theme}`] = { ...side(theme), ...block(board, ".on-board") };
}

function hex(set: Record<string, string>, name: string): string {
  const value = set[name] ?? "";
  const other = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  return other ? hex(set, other) : value;
}

function luminance(colour: string): number {
  const digits = colour.length === 4 ? colour.replace(/[\da-f]/gi, "$&$&") : colour;
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const c = Number.parseInt(digits.slice(at, at + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(one: string, two: string): number {
  const [a = 0, b = 0] = [luminance(one), luminance(two)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

for (const [where, set] of Object.entries(surfaces)) {
  test(`${where}: sheets are solid, and every word colour reads on the page, a card and a sheet`, () => {
    const unreadable: string[] = [];
    for (const under of ["--bg", "--card", "--sheet"]) {
      expect(hex(set, under), under).toMatch(/^#([\da-f]{3}|[\da-f]{6})$/i);
      for (const word of ["--tx", "--tx2", "--agent-word", "--mark-word", "--ok-word", "--warn-word"]) {
        const ratio = contrast(hex(set, word), hex(set, under));
        if (!(ratio >= 4.5)) unreadable.push(`${word} on ${under}: ${ratio.toFixed(2)}`);
      }
    }
    expect(unreadable).toEqual([]);
  });
}
