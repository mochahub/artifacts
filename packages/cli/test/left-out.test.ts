import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { leftOutProblems, setAside } from "../src/bundle/left-out.ts";
import { safeTarget, writeFiles } from "../src/commands/library.ts";
import { sha256 } from "../src/hash.ts";

/** A folder holding these files. */
function folder(files: Record<string, string>, root = mkdtempSync(join(tmpdir(), "artifacts-untrusted-"))) {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return realpathSync(root);
}

describe("names a pull never writes", () => {
  const refuses = (path: string) => expect([path, safeTarget("/a/b", path)]).toEqual([path, null]);

  test("the CLI's and Bun's own files, in any case and at any depth", () => {
    for (const path of [
      "lint.rules.js",
      "Lint.Rules.JS",
      "lint.rule\u017f.js",
      "sub/lint.rules.js",
      "bunfig.toml",
      "sub/BUNFIG.toml",
      "bun\ufb01g.toml",
      "bunfig.toml. ",
    ])
      refuses(path);
  });

  test("a folder git would take for a repository", () => {
    for (const path of ["HEAD", "head", "deep/er/HEAD", ".git/config", "sub/.GIT/HEAD"]) refuses(path);
    // Git refuses to look in a folder with no HEAD, so what else is in it doesn't matter.
    const root = folder({ config: "[core]\n\tbare = true\n", "objects/info/x": "", "refs/x": "" });
    const git = Bun.spawnSync(["git", "rev-parse", "--absolute-git-dir"], { cwd: root });
    expect(git.stdout.toString().trim()).not.toBe(root);
  });

  test("settings under a dot, and files agents take as instructions", () => {
    for (const path of [
      ".env",
      ".mcp.json",
      ".claude/settings.json",
      "a/.vscode/tasks.json",
      "\u200b.npmrc",
      ".artifacts/render/x",
      "CLAUDE.md",
      "docs/claude.md",
      "CLAUDE.local.md",
      "AGENTS.md",
      "AGENTS.override.md",
      "Gemini.md",
    ])
      refuses(path);
  });

  test("ordinary files are written", () => {
    for (const path of [
      "index.html",
      "constructor",
      "img/head/a.png",
      "head.html",
      "docs/agents.html",
      "a.b/__x.html",
    ]) {
      expect(safeTarget("/a/b", path)).toBe(join("/a/b", path));
    }
  });
});

describe("a file a pull left out", () => {
  const file = (path: string, body: string) => ({ path, body: Buffer.from(body), hash: sha256(body) });
  const pulled = async (...files: ReturnType<typeof file>[]) => {
    const root = folder({});
    const cache = new Map<string, Uint8Array>(files.map(({ hash, body }) => [hash, body]));
    const listed = files.map(({ path, hash, body }) => ({
      path,
      hash,
      size: body.length,
      type: "",
      url: "",
    }));
    const { written, skipped } = await writeFiles(root, listed, () => true, cache);
    setAside(root, 3, skipped);
    return { root, written, skipped: skipped.map(({ path }) => path) };
  };

  test("is kept under another name, and the next publish says it's missing", async () => {
    const { root, written, skipped } = await pulled(file("index.html", "<p>"), file("AGENTS.md", "# Plan"));
    expect({ written, skipped }).toEqual({ written: 1, skipped: ["AGENTS.md"] });
    expect(existsSync(join(root, "AGENTS.md"))).toBe(false);
    const [problem, ...rest] = leftOutProblems(root, new Set(["index.html"]));
    expect(rest).toEqual([]);
    expect(problem).toMatchObject({ rule: "files/left-out", severity: "warning", file: "AGENTS.md" });
    const copy = /read (\S+),/.exec(problem?.message ?? "")?.[1] as string;
    expect(readFileSync(join(root, copy), "utf8")).toBe("# Plan");
    // Put back, it's in the next version like any other file.
    expect(leftOutProblems(root, new Set(["index.html", "AGENTS.md"]))).toEqual([]);
  });

  test("nothing is said when nothing was left out", async () => {
    const { root } = await pulled(file("index.html", "<p>"));
    expect(existsSync(join(root, ".artifacts"))).toBe(false);
    expect(leftOutProblems(root, new Set())).toEqual([]);
  });
});
