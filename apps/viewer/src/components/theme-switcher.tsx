import { setTheme, THEME_OPTIONS, theme } from "../theme.ts";

/** Site-wide light / dark / automatic switcher, reusing the kit's segmented pill. */
export function ThemeSwitcher({ compact }: { compact?: boolean }) {
  return (
    <fieldset class={compact ? "seg theme-seg compact" : "seg theme-seg"} aria-label="Theme">
      {THEME_OPTIONS.map(([value, label]) => (
        <button
          type="button"
          key={value}
          aria-pressed={theme.value === value}
          onClick={() => setTheme(value)}
        >
          {label}
        </button>
      ))}
    </fieldset>
  );
}
