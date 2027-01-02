import { describe, expect, test } from "bun:test";
import {
  BridgeRequest,
  BridgeResponse,
  DEFAULT_ORG_SETTINGS,
  EditComment,
  GuestName,
  isGenerated,
  Manifest,
  normalizeTrustedOrigin,
  OrgSettings,
  PatchOrg,
  Slug,
  TrustedOrigin,
} from "./index.ts";
import { articleStyle, fontStack, themeCss } from "./theme-css.ts";

const spec = {
  project: "camerabuddy",
  slug: "roadmap",
  visibility: "org",
  title: "Camera Buddy roadmap",
  theme: { accent: "#ff9f0a", font: "inter", mode: "auto" },
  backend: { src: "api/index.ts" },
  pages: [
    { id: "plan", kind: "article", src: "README.md" },
    { id: "research-01", kind: "article", src: "research/01-wifi.md", group: "Research" },
    {
      id: "mocks",
      kind: "canvas",
      boards: [{ id: "onboarding", title: "Onboarding", subtitle: "First run", src: "mocks/body-01.html" }],
      styles: ["mocks/mock.css"],
      scripts: ["mocks/img/photos.js", "mocks/mock.js"],
    },
  ],
};

describe("manifest", () => {
  test("fills defaults", () => {
    const parsed = Manifest.parse({
      ...spec,
      theme: {},
      pages: [
        { id: "m", kind: "canvas", boards: [{ id: "b", title: "B", src: "b.html" }] },
        { id: "p", kind: "prototype", src: "index.html" },
      ],
    });
    expect(parsed.theme?.mode).toBeUndefined();
    expect(parsed.pages[0]).toMatchObject({ styles: [], scripts: [] });
    expect(parsed.pages[1]).toMatchObject({ device: "iphone" });
  });

  test.each(["/etc/passwd", "../up.md", "a/../../b.md", "a\\..\\b.md", ""])("refuses the path %p", (src) => {
    expect(Manifest.safeParse({ ...spec, pages: [{ id: "p", kind: "article", src }] }).success).toBe(false);
  });

  test("needs a page", () => {
    expect(Manifest.safeParse({ ...spec, pages: [] }).success).toBe(false);
  });

  test("refuses reserved and malformed slugs", () => {
    for (const slug of ["api", "s", "settings", "sign-in", "Has-Caps", "a_b", "", "x".repeat(41)]) {
      expect(Slug.safeParse(slug).success).toBe(false);
    }
    expect(Slug.safeParse("roadmap-2").success).toBe(true);
  });
});

describe("bridge messages", () => {
  test("round trips every request kind", () => {
    const ops = [
      { kind: "get", scope: "shared", key: "votes" },
      { kind: "list", scope: "me", prefix: "todos/" },
      { kind: "put", scope: "shared", key: "votes", value: { a: 1 }, ifMatch: "*" },
      { kind: "delete", scope: "me", key: "x" },
      { kind: "file.put", scope: "me", name: "a.jpg", blob: new Blob(["x"]) },
      { kind: "file.url", scope: "me", name: "a.jpg" },
      { kind: "file.list", scope: "shared" },
      { kind: "file.delete", scope: "shared", name: "a.jpg" },
      { kind: "whoami" },
    ];
    for (const op of ops) expect(BridgeRequest.safeParse({ artifacts: 1, id: "1", op }).success).toBe(true);
  });

  test("refuses another protocol version and unknown ops", () => {
    expect(BridgeRequest.safeParse({ artifacts: 2, id: "1", op: { kind: "whoami" } }).success).toBe(false);
    expect(BridgeRequest.safeParse({ artifacts: 1, id: "1", op: { kind: "eval" } }).success).toBe(false);
  });

  test("error responses carry a known code", () => {
    const base = { artifacts: 1, id: "1", ok: false };
    expect(BridgeResponse.safeParse({ ...base, error: { code: "read_only", message: "x" } }).success).toBe(
      true,
    );
    expect(BridgeResponse.safeParse({ ...base, error: { code: "nope", message: "x" } }).success).toBe(false);
  });
});

describe("names that routes would swallow", () => {
  test("refuses the word search as a project, and compare as a page", () => {
    expect(Slug.safeParse("search").success).toBe(false);
    const page = (id: string) => ({ ...spec, pages: [{ id, kind: "article", src: "a.md" }] });
    expect(Manifest.safeParse(page("compare")).success).toBe(false);
    expect(Manifest.safeParse(page("compare-2")).success).toBe(true);
  });
});

describe("blank text", () => {
  test("a comment of whitespace is refused", () => {
    expect(EditComment.safeParse({ body: "   \n" }).success).toBe(false);
    expect(EditComment.safeParse({ body: "Looks right" }).success).toBe(true);
  });

  test("a guest name is trimmed, and spaces are no name", () => {
    expect(GuestName.parse({ name: "  Riley " })).toEqual({ name: "Riley" });
    expect(GuestName.safeParse({ name: "   " }).success).toBe(false);
  });
});

describe("theme values can't become CSS", () => {
  const evil = [
    "#fff;}body{display:none",
    "url(https://evil.test/x)",
    'x"}*{background:url(https://evil.test)}',
    "expression(alert(1))",
    "#00000g",
  ];

  test("the manifest refuses them", () => {
    const base = { project: "a", slug: "b", title: "c", pages: [{ id: "d", kind: "article", src: "e.md" }] };
    for (const value of evil) {
      expect(Manifest.safeParse({ ...base, theme: { accent: value } }).success).toBe(false);
      expect(Manifest.safeParse({ ...base, theme: { font: value } }).success).toBe(false);
      expect(Manifest.safeParse({ ...base, theme: { neutrals: { bg: value } } }).success).toBe(false);
    }
    expect(Manifest.safeParse({ ...base, theme: { radius: 9999 } }).success).toBe(false);
    expect(Manifest.safeParse({ ...base, theme: { neutrals: { other: "#000000" } } }).success).toBe(false);
  });

  test("the code that writes CSS drops them, whatever the schema let through", () => {
    for (const value of evil) {
      const theme = { accent: value, font: value, display: value, neutrals: { bg: value } };
      expect(articleStyle(theme as never)).toEqual({});
      expect(themeCss(theme as never)).toBe("");
    }
    expect(articleStyle({ radius: "4px;}" as never })).toEqual({});
  });

  test("good values come through", () => {
    expect(articleStyle({ accent: "#00a36c", radius: 4, display: "serif" })).toMatchObject({
      "--theme-accent": "#00a36c",
      "--theme-radius": "4px",
    });
    expect(themeCss({ accent: "#ffffff" })).toContain("--art-on-accent:#141414");
    expect(themeCss({ accent: "#101010" })).toContain("--art-on-accent:#ffffff");
    expect(fontStack("Acme Sans")).toStartWith('"Acme Sans"');
  });
});

describe("isGenerated", () => {
  test("is what render writes, wherever a board lives (05)", () => {
    for (const path of [
      "__og.webp",
      "__backend.js",
      "__articles/plan.html",
      `__renders/${"a".repeat(64)}.webp`,
      "__board-onboarding.html",
      "mocks/__board-onboarding.html",
      "mocks/deep/__live-hero.html",
    ]) {
      expect(isGenerated(path)).toBe(true);
    }
  });

  test("leaves an author's own files alone, even under a name that starts with __", () => {
    for (const path of [
      "artifact.json",
      "mocks/body-01.html",
      "assets/__img/logo.png",
      "__drafts/notes.md",
      "mocks/__shared.css",
      "__articles/plan.md/extra.html",
    ]) {
      expect(isGenerated(path)).toBe(false);
    }
  });
});

describe("trusted origins", () => {
  test("normalizes exact HTTPS origins, including ports, IPv4 and IPv6", () => {
    expect(normalizeTrustedOrigin("https://MEDIA.Example.Test:443/")).toBe("https://media.example.test");
    expect(normalizeTrustedOrigin("  https://media.example.test:8443  ")).toBe(
      "https://media.example.test:8443",
    );
    expect(normalizeTrustedOrigin("https://192.168.1.50:8443")).toBe("https://192.168.1.50:8443");
    expect(normalizeTrustedOrigin("https://[fd7a:115c:a1e0::1]:8443")).toBe(
      "https://[fd7a:115c:a1e0::1]:8443",
    );
    expect(TrustedOrigin.parse("HTTPS://NAS.LOCAL")).toBe("https://nas.local");
  });

  test.each([
    "",
    "http://media.example.test",
    "https://",
    "https://*.example.test",
    "https://*",
    "https://user:pass@media.example.test",
    "https://@media.example.test",
    "https://media.example.test/path",
    "https://media.example.test/a/..",
    "https://media.example.test//",
    "https://media.example.test?x=1",
    "https://media.example.test/?",
    "https://media.example.test#frag",
    "https://media.example.test/#",
    "https://media.example.test:0",
    "https://media.example.test:",
    "https://media.example.test; script-src *",
    "https://media.example.test https://other.example.test",
    "javascript:alert(1)",
    "media.example.test",
  ])("rejects %p", (value) => {
    expect(normalizeTrustedOrigin(value)).toBeNull();
    expect(TrustedOrigin.safeParse(value).success).toBe(false);
  });

  test("OrgSettings defaults trustedOrigins to empty and deduplicates, while PatchOrg ignores it", () => {
    const { trustedOrigins: _, ...legacy } = DEFAULT_ORG_SETTINGS;
    expect(OrgSettings.parse(legacy).trustedOrigins).toEqual([]);
    expect(
      OrgSettings.parse({
        ...legacy,
        trustedOrigins: ["https://MEDIA.Example.Test:443", "https://media.example.test/"],
      }).trustedOrigins,
    ).toEqual(["https://media.example.test"]);
    const patch = PatchOrg.parse({
      settings: { defaultVisibility: "me", trustedOrigins: ["https://evil.test"] },
    });
    expect("trustedOrigins" in (patch.settings ?? {})).toBe(false);
  });
});
