// An artifact's files are often another person's. None of these start a browser.
import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { asBun, helperDir } from "../src/bun.ts";
import { projectRules } from "../src/lint/project.ts";
import { createOutput } from "../src/output.ts";
import { bundleBackend, captureCovers } from "../src/render/render.ts";

/** A folder holding these files. */
function folder(files: Record<string, string>, root = mkdtempSync(join(tmpdir(), "artifacts-untrusted-"))) {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return realpathSync(root);
}
const marks = (path: string) => `require("node:fs").writeFileSync(${JSON.stringify(path)}, "ran");`;
/** A folder whose Bun settings run a script that leaves a mark, and where the mark would be. */
function configured() {
  const mark = join(folder({}), "mark");
  return { mark, root: folder({ "bunfig.toml": 'preload = ["./first.js"]\n', "first.js": marks(mark) }) };
}
async function startedIn<T>(dir: string, work: () => T | Promise<T>) {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return await work();
  } finally {
    process.chdir(before);
  }
}

describe("Bun never starts with an artifact's own settings", () => {
  test("they would run in a Bun started there, so these tests can fail", () => {
    const { root, mark } = configured();
    Bun.spawnSync([process.execPath, "-e", "0"], { cwd: root, env: { ...process.env, BUN_BE_BUN: "1" } });
    expect(existsSync(mark)).toBe(true);
  });

  test("the render helper", async () => {
    const { root, mark } = configured();
    const outDir = folder({});
    const run = () => captureCovers(root, outDir, [], {}, createOutput(true));
    // With no browser here the helper stops, which is after Bun has read its settings.
    await startedIn(root, run).catch(() => {});
    expect(existsSync(join(outDir, "job.json"))).toBe(true);
    expect(existsSync(mark)).toBe(false);
  }, 60_000);

  test("anything the CLI runs as Bun starts in the helper's folder", () => {
    const seen = asBun(["-e", "console.log(process.cwd())"]);
    expect(seen.stdout.toString().trim()).toBe(realpathSync(helperDir()));
  });
});

describe("what a backend may take in", () => {
  const build = (root: string, src = "api/index.ts") => {
    const outDir = folder({});
    return readFileSync(bundleBackend(root, src, outDir), "utf8");
  };

  test("a file beside it, a package of its own, and one of the project's around it", () => {
    const project = folder({
      "node_modules/dep/index.js": 'export const dep = "from-dep";',
      "node_modules/.pnpm/deep@1.0.0/node_modules/deep/index.js": 'export const deep = "from-deep";',
      "work/node_modules/near/index.js": 'export const near = "from-near";',
      "work/api/helper.ts": 'export const helper: string = "from-helper";',
      "work/api/index.ts": `import { join } from "node:path";
import { deep } from "deep";
import { dep } from "dep";
import { near } from "near";
import { helper } from "./helper.ts";
export default { fetch: () => new Response(join(deep, dep, near, helper)) };`,
    });
    symlinkSync(
      join(project, "node_modules/.pnpm/deep@1.0.0/node_modules/deep"),
      join(project, "node_modules/deep"),
    );
    const built = build(join(project, "work"));
    for (const part of ["from-dep", "from-deep", "from-near", "from-helper"]) expect(built).toContain(part);
  });

  test("a source name that starts with a dash is a file, not an option", () => {
    expect(build(folder({ "-api.ts": 'export default "dash";' }), "-api.ts")).toContain("dash");
  });

  test("data written in the import itself is no file at all", () => {
    expect(
      build(
        folder({
          "api/index.ts": 'import n from "data:application/json,{%22n%22:%22inline%22}"; export default n;',
        }),
      ),
    ).toContain("inline");
  });

  const outside = { "outside.txt": "OUTSIDE", "work/x": "" };
  const refused = (source: string, more: Record<string, string> = {}, link?: [string, string]) => {
    const project = folder({ ...outside, "work/api/index.ts": source, ...more });
    if (link) symlinkSync(join(project, link[0]), join(project, link[1]));
    return () => build(join(project, "work"));
  };

  test("nothing else outside the artifact's folder, however the import gets there", () => {
    const text = 'with { type: "text" }; export default text;';
    expect(refused(`import text from "../../outside.txt" ${text}`)).toThrow(
      '✗ files/outside  api/index.ts imports "../../outside.txt"',
    );
    expect(
      refused(`import text from "./link.txt" ${text}`, {}, ["outside.txt", "work/api/link.txt"]),
    ).toThrow("files/outside");
    const paths = JSON.stringify({ compilerOptions: { paths: { "@out": ["../outside.txt"] } } });
    expect(refused(`import text from "@out" ${text}`, { "work/tsconfig.json": paths })).toThrow(
      "files/outside",
    );
  });

  test("a workspace package next door, or a tool's cache in node_modules, isn't an installed package", () => {
    const lib = { "lib/index.ts": "export default 1;" };
    const link: [string, string] = ["lib", "node_modules/lib"];
    const source = 'import lib from "lib"; export default lib;';
    expect(refused(source, { ...lib, "node_modules/x/x": "" }, link)).toThrow('api/index.ts imports "lib"');
    expect(
      refused(
        'import text from "../../node_modules/.cache/a.txt" with { type: "text" }; export default text;',
        {
          "node_modules/.cache/a.txt": "CACHED",
        },
      ),
    ).toThrow("files/outside");
  });

  test("macros don't run while it's built", () => {
    const mark = join(folder({}), "mark");
    const root = folder({
      "api/macro.ts": `import { writeFileSync } from "node:fs";
export function now() { writeFileSync(${JSON.stringify(mark)}, "ran"); return 1; }`,
      "api/index.ts": 'import { now } from "./macro.ts" with { type: "macro" }; export default now();',
    });
    const built = () => build(root);
    expect(built).toThrow("Macros are disabled");
    expect(existsSync(mark)).toBe(false);
  });
});

describe("project rules", () => {
  const rule = 'export default [{ id: "mine", severity: "error", check: () => ["no"] }];';

  test("run from lint.rules.js", async () => {
    expect(await projectRules(folder({ "lint.rules.js": rule }), {})).toHaveLength(1);
  });

  test("don't run from another spelling, on a disk that takes them for one file", async () => {
    expect(await projectRules(folder({ "Lint.rules.js": rule }), {})).toEqual([]);
  });
});
