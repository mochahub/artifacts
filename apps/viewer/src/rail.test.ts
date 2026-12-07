import { afterEach, describe, expect, test } from "bun:test";
import {
  clampWidth,
  parseWidth,
  RAIL_COLLAPSED_KEY,
  RAIL_DEFAULT,
  RAIL_MAX,
  RAIL_MIN,
  RAIL_WIDTH_KEY,
  railCollapsed,
  railWidth,
  setRailCollapsed,
  setRailWidth,
} from "./rail.ts";

const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

afterEach(() => {
  railWidth.value = RAIL_DEFAULT;
  railCollapsed.value = false;
  if (realStorage) Object.defineProperty(globalThis, "localStorage", realStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

function fakeStorage() {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    },
  });
  return data;
}

describe("rail width", () => {
  test("keeps a width between the minimum and maximum, in whole pixels", () => {
    expect(clampWidth(100)).toBe(RAIL_MIN);
    expect(clampWidth(9999)).toBe(RAIL_MAX);
    expect(clampWidth(280.6)).toBe(281);
    expect(clampWidth(Number.NaN)).toBe(RAIL_DEFAULT);
  });

  test("reads a remembered width and falls back to the default for anything else", () => {
    expect(parseWidth("320")).toBe(320);
    expect(parseWidth("12")).toBe(RAIL_MIN);
    expect(parseWidth(null)).toBe(RAIL_DEFAULT);
    expect(parseWidth("")).toBe(RAIL_DEFAULT);
    expect(parseWidth("wide")).toBe(RAIL_DEFAULT);
  });

  test("is wider than the old 240px rail by default", () => {
    expect(RAIL_DEFAULT).toBeGreaterThan(240);
    expect(railWidth.value).toBe(RAIL_DEFAULT);
  });

  test("remembers a new width, clamped", () => {
    const data = fakeStorage();
    setRailWidth(1000);
    expect(railWidth.value).toBe(RAIL_MAX);
    expect(data.get(RAIL_WIDTH_KEY)).toBe(String(RAIL_MAX));
  });

  test("remembers whether the rail is hidden", () => {
    const data = fakeStorage();
    setRailCollapsed(true);
    expect(railCollapsed.value).toBe(true);
    expect(data.get(RAIL_COLLAPSED_KEY)).toBe("true");
    setRailCollapsed(false);
    expect(data.get(RAIL_COLLAPSED_KEY)).toBe("false");
  });

  test("still works when the browser blocks storage", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });
    setRailWidth(260);
    setRailCollapsed(true);
    expect(railWidth.value).toBe(260);
    expect(railCollapsed.value).toBe(true);
  });
});
