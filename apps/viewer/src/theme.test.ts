import { afterEach, describe, expect, test } from "bun:test";
import { applyTheme, initTheme, parseTheme, readTheme, setTheme, THEME_KEY, theme } from "./theme.ts";

const real = {
  localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
  document: Object.getOwnPropertyDescriptor(globalThis, "document"),
  addEventListener: Object.getOwnPropertyDescriptor(globalThis, "addEventListener"),
  removeEventListener: Object.getOwnPropertyDescriptor(globalThis, "removeEventListener"),
};

afterEach(() => {
  theme.value = "auto";
  for (const [name, descriptor] of Object.entries(real)) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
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

function fakeDocument() {
  const dataset: Record<string, string | undefined> = {};
  const styleProps = new Map<string, string>();
  const metas = [
    { media: "(prefers-color-scheme: light)", content: "#f5f6f8" },
    { media: "(prefers-color-scheme: dark)", content: "#15171c" },
  ];
  const root = {
    dataset,
    style: {
      get colorScheme() {
        return styleProps.get("color-scheme") ?? "";
      },
      set colorScheme(value: string) {
        styleProps.set("color-scheme", value);
      },
      removeProperty(name: string) {
        styleProps.delete(name);
      },
    },
  };
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      documentElement: root,
      querySelectorAll: () => metas,
    },
  });
  return { root, metas };
}

describe("site theme", () => {
  test("parses only light, dark, and auto", () => {
    expect(parseTheme("light")).toBe("light");
    expect(parseTheme("dark")).toBe("dark");
    expect(parseTheme("auto")).toBe("auto");
    expect(parseTheme("sepia")).toBeNull();
    expect(parseTheme(null)).toBeNull();
  });

  test("defaults to auto and carries forward the legacy article theme key", () => {
    fakeStorage();
    expect(readTheme()).toBe("auto");

    fakeStorage({ "artifacts.read.theme": "dark" });
    expect(readTheme()).toBe("dark");

    fakeStorage({ "artifacts.read.theme": "dark", [THEME_KEY]: "light" });
    expect(readTheme()).toBe("light");
  });

  test("setTheme updates storage, root attributes, color-scheme, and theme-color meta tags", () => {
    const data = fakeStorage();
    const { root, metas } = fakeDocument();

    setTheme("dark");
    expect(theme.value).toBe("dark");
    expect(data.get(THEME_KEY)).toBe("dark");
    expect(root.dataset.theme).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");
    expect(metas.map((meta) => meta.content)).toEqual(["#15171c", "#15171c"]);

    setTheme("light");
    expect(theme.value).toBe("light");
    expect(data.get(THEME_KEY)).toBe("light");
    expect(root.dataset.theme).toBe("light");
    expect(root.style.colorScheme).toBe("light");
    expect(metas.map((meta) => meta.content)).toEqual(["#f5f6f8", "#f5f6f8"]);

    setTheme("auto");
    expect(theme.value).toBe("auto");
    expect(data.get(THEME_KEY)).toBe("auto");
    expect("theme" in root.dataset).toBe(false);
    expect(root.style.colorScheme).toBe("");
    expect(metas.map((meta) => meta.content)).toEqual(["#f5f6f8", "#15171c"]);
  });

  test("applyTheme is safe without a DOM", () => {
    Reflect.deleteProperty(globalThis, "document");
    expect(() => applyTheme("dark")).not.toThrow();
  });

  test("initTheme applies the remembered theme and syncs across tabs", () => {
    const data = fakeStorage({ [THEME_KEY]: "dark" });
    const { root } = fakeDocument();
    const listeners = new Map<string, Set<(event: StorageEvent) => void>>();
    Object.defineProperty(globalThis, "addEventListener", {
      configurable: true,
      value: (type: string, fn: (event: StorageEvent) => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
    });
    Object.defineProperty(globalThis, "removeEventListener", {
      configurable: true,
      value: (type: string, fn: (event: StorageEvent) => void) => {
        listeners.get(type)?.delete(fn);
      },
    });

    const stop = initTheme();
    expect(theme.value).toBe("dark");
    expect(root.dataset.theme).toBe("dark");

    data.set(THEME_KEY, "light");
    for (const fn of listeners.get("storage") ?? []) fn({ key: THEME_KEY } as StorageEvent);
    expect(theme.value).toBe("light");
    expect(root.dataset.theme).toBe("light");

    // Unrelated storage keys do not disturb the theme.
    for (const fn of listeners.get("storage") ?? []) fn({ key: "artifacts.other" } as StorageEvent);
    expect(theme.value).toBe("light");

    stop();
    expect(listeners.get("storage")?.size ?? 0).toBe(0);
  });
});
