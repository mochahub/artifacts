import { signal } from "@preact/signals";
import { readStored, writeStored } from "./storage.ts";

// The desktop rail's width and whether it is hidden, remembered on this device. Read when the module
// loads, so a page never paints at the default first and then jumps.

export const RAIL_WIDTH_KEY = "artifacts.rail.width";
export const RAIL_COLLAPSED_KEY = "artifacts.rail.collapsed";

export const RAIL_DEFAULT = 300;
/** Narrow enough to be out of the way, wide enough that the Light/Dark/Automatic switcher never clips. */
export const RAIL_MIN = 216;
export const RAIL_MAX = 440;
/** One arrow press on the resize handle; Shift moves three. */
export const RAIL_STEP = 16;

export function clampWidth(value: number): number {
  if (!Number.isFinite(value)) return RAIL_DEFAULT;
  return Math.round(Math.min(RAIL_MAX, Math.max(RAIL_MIN, value)));
}

export function parseWidth(value: string | null): number {
  const width = value === null ? Number.NaN : Number.parseFloat(value);
  return Number.isFinite(width) ? clampWidth(width) : RAIL_DEFAULT;
}

export const railWidth = signal(parseWidth(readStored(RAIL_WIDTH_KEY)));
export const railCollapsed = signal(readStored(RAIL_COLLAPSED_KEY) === "true");

export function setRailWidth(value: number) {
  const width = clampWidth(value);
  railWidth.value = width;
  writeStored(RAIL_WIDTH_KEY, String(width));
}

export function setRailCollapsed(value: boolean) {
  railCollapsed.value = value;
  writeStored(RAIL_COLLAPSED_KEY, String(value));
}
