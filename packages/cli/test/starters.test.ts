import { describe, expect, test } from "bun:test";
import { TEMPLATES, TYPE_STARTERS } from "@artifacts/kit/templates";
import { buildArticle } from "@artifacts/schema/article";
import { SKILL_FILES } from "../../../skill/index.ts";
import { kitFiles } from "../src/kit.ts";

// What a reader sees of a starter, as far as its text can say. templates.e2e.test.ts runs them in WebKit.
describe("starters", () => {
  test("a template's tables wrap on a phone instead of being cut at its edge", () => {
    for (const [name, files] of Object.entries(TEMPLATES)) {
      const source = files["doc.md"];
      if (!source) continue;
      const { html } = buildArticle({
        path: "doc.md",
        source: source.replace(/^::frame.*$/m, ""),
        readFile: () => "",
        blobHash: () => undefined,
        frameHash: () => undefined,
        mermaid: new Map(),
      });
      const plain = html.replace(/<div data-component="compare".*?<\/table>/gs, "").includes("<table");
      expect(`${name}: ${plain}`).toBe(`${name}: false`);
    }
  });

  test("a cover's words can be read when a phone shows it at a quarter of its size", () => {
    for (const [name, files] of Object.entries(TEMPLATES)) {
      if (!files["boards/cover.html"]) continue;
      const sizes = [...(files["style.css"] as string).matchAll(/font(?:-size)?:[^;]*?(\d+)px/g)];
      expect(sizes.length).toBeGreaterThan(0);
      for (const [rule, size] of sizes) expect(`${name} ${rule} ${Number(size) >= 32}`).toEndWith("true");
    }
  });

  test("tokens.css alone gives every token the theme guide lists, because free-form pages link nothing else", () => {
    const tokens = kitFiles()["vendor/artifacts-kit/tokens.css"] as string;
    const listed = new Set((SKILL_FILES["references/theme.md"] as string).match(/--art-[a-z0-9-]+/g));
    expect(listed.size).toBeGreaterThan(8);
    for (const token of listed) expect(`${token} ${tokens.includes(`${token}:`)}`).toBe(`${token} true`);
  });

  test("a sheet shows its first rows in the page itself, the same as its fixture", () => {
    const sheet = TYPE_STARTERS.sheets;
    const rows = /id="starting-cells">([^<]+)</.exec(sheet["index.html"])?.[1] ?? "null";
    expect(JSON.parse(rows)).toEqual(JSON.parse(sheet["fixtures/data.json"]).shared["intake-sheet"].cells);
  });
});
