import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEMPLATES } from "@artifacts/kit/templates";
import { buildArticle } from "@artifacts/schema/article";

function build(source: string, root: string, bundle: Record<string, string>) {
  return buildArticle({
    path: "README.md",
    source,
    readFile: (path: string) => readFileSync(join(root, path), "utf8"),
    blobHash: (path) => bundle[path],
    frameHash: () => undefined,
    mermaid: new Map(),
  });
}

describe("articles", () => {
  test("an image whose name needs percent-encoding is found in the bundle", () => {
    const built = build("![x](<my pic.png>)\n", tmpdir(), { "my pic.png": "abc" });
    expect(built.problems).toEqual([]);
    expect(built.html).toContain("artifacts:blob/abc");
  });

  test("a colon inside text is text: times, ratios, ports", () => {
    const text = "At 02:00 it copies 3:1 to localhost:8080, see note:this";
    for (const source of [`${text}.\n`, `- ${text}.\n`, `| When |\n| - |\n| ${text}. |\n`]) {
      const { html, blocks, problems } = build(source, tmpdir(), {});
      expect(problems).toEqual([]);
      expect(html).toContain(`${text}.`);
      expect(html).not.toContain("<div");
      expect(blocks[0]?.text).toContain(`${text}.`);
    }
  });

  test("a chart is drawn from a bundled file, and its labels are escaped", () => {
    const root = mkdtempSync(join(tmpdir(), "artifacts-article-"));
    writeFileSync(
      join(root, "c.json"),
      JSON.stringify({
        type: "bar",
        labels: ["<script>alert(1)</script>", "b"],
        series: [{ name: "s", values: [1, 2] }],
      }),
    );
    const built = build("::chart{src=c.json}\n", root, { "c.json": "h" });
    expect(built.problems).toEqual([]);
    expect(built.html).toContain("<svg");
    expect(built.html).not.toContain("<script");
  });

  test("a chart that isn't in the bundle is never read", () => {
    // A file beside the article that the crawl did not let in, as a link out of the folder would be.
    const root = mkdtempSync(join(tmpdir(), "artifacts-article-"));
    writeFileSync(
      join(root, "secret.json"),
      JSON.stringify({ type: "bar", labels: ["TOP-SECRET"], series: [] }),
    );
    const built = build("::chart{src=secret.json}\n", root, {});
    expect(built.problems.map((problem) => problem.rule)).toEqual(["files/missing"]);
    expect(built.html).not.toContain("TOP-SECRET");
  });

  test("a chart file of the wrong shape is a problem, not a crash", () => {
    const root = mkdtempSync(join(tmpdir(), "artifacts-article-"));
    writeFileSync(join(root, "c.json"), '{"labels": 5}');
    const built = build("::chart{src=c.json}\n", root, { "c.json": "h" });
    expect(built.problems.map((problem) => problem.rule)).toEqual(["files/missing"]);
  });
  test("every template's article closes its components, so no fence shows on the page", () => {
    for (const [name, files] of Object.entries(TEMPLATES)) {
      const source = files["doc.md"];
      if (!source) continue;
      const built = build(source.replace(/^::frame.*$/m, ""), "/nowhere", {});
      expect(`${name}: ${built.html.includes(":::")}`).toBe(`${name}: false`);
    }
  });
});
