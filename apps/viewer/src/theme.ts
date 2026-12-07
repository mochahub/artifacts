import { signal } from "@preact/signals";
import { readStored, writeStored } from "./storage.ts";

export type ThemePreference = "light" | "dark" | "auto";

export const THEME_KEY = "artifacts.theme";
const LEGACY_THEME_KEY = "artifacts.read.theme";
const LIGHT_COLOR = "#f5f6f8";
const DARK_COLOR = "#15171c";

export const THEME_OPTIONS = [
  ["light", "Light"],
  ["dark", "Dark"],
  ["auto", "Automatic"],
] as const;

export function parseTheme(value: string | null): ThemePreference | null {
  return value === "light" || value === "dark" || value === "auto" ? value : null;
}

export function readTheme(): ThemePreference {
  return parseTheme(readStored(THEME_KEY)) ?? parseTheme(readStored(LEGACY_THEME_KEY)) ?? "auto";
}

export const theme = signal<ThemePreference>("auto");

export function applyTheme(value: ThemePreference) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (value === "auto") {
    delete root.dataset.theme;
    root.style.removeProperty("color-scheme");
  } else {
    root.dataset.theme = value;
    root.style.colorScheme = value;
  }
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content =
      value === "light"
        ? LIGHT_COLOR
        : value === "dark"
          ? DARK_COLOR
          : meta.media.includes("dark")
            ? DARK_COLOR
            : LIGHT_COLOR;
  }
}

export function setTheme(value: ThemePreference) {
  theme.value = value;
  writeStored(THEME_KEY, value);
  applyTheme(value);
}

/** Applies the remembered theme immediately and keeps open tabs in sync. */
export function initTheme() {
  const current = readTheme();
  theme.value = current;
  applyTheme(current);
  if (typeof addEventListener === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== THEME_KEY && event.key !== LEGACY_THEME_KEY) return;
    const next = readTheme();
    theme.value = next;
    applyTheme(next);
  };
  addEventListener("storage", onStorage);
  return () => removeEventListener("storage", onStorage);
}
