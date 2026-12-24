import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEMPLATES } from "@artifacts/kit/templates";
import { ARTIFACT_TYPES } from "@artifacts/schema";
import { initCommand } from "../src/commands/write.ts";
import { type Output, UsageError } from "../src/output.ts";
import { isStarterSummary } from "../src/publish.ts";
import { cli, sandbox } from "./sandbox.ts";

// Rejected flags must fail at the command boundary, before any filesystem writes.
const out: Output = {
  json: true,
  say() {
    throw new Error("unexpected output");
  },
  warn() {
    throw new Error("unexpected warning");
  },
  result() {
    throw new Error("unexpected success");
  },
};

test.each([
  [{ template: "prd", kind: "article" }, "Use --template or --kind"],
  [{ template: "constructor" }, "weekly-status"],
  [{ template: "missing" }, "weekly-status"],
  [{ type: "constructor" }, "--type is one of"],
  [{ type: "docs", kind: "article" }, "Use --type on its own"],
  [{ type: "docs", template: "prd" }, "Use --type on its own"],
  [{ kind: "constructor" }, "--kind is canvas, article or prototype"],
  [{ slug: "../outside", "in-repo": true }, "--slug uses"],
])("init rejects invalid flags %j before writing", (flags, message) => {
  const run = () => initCommand({ args: {}, rest: [], flags, usage: () => new UsageError("usage") }, out);
  expect(run).toThrow(UsageError);
  expect(run).toThrow(message);
});

test("init accepts a positional slug with --type docs", async () => {
  const box = sandbox();
  const dir = mkdtempSync(join(tmpdir(), "artifacts-init-slug-"));
  const result = await cli(["init", "wording-clarity-audit", "--type", "docs", "--json"], box.env, dir);
  expect(result.code).toBe(0);
  const body = JSON.parse(result.stdout);
  expect(body.slug).toBe("wording-clarity-audit");
  expect(body.type).toBe("docs");
  const manifestPath = join(dir, ".artifacts/work/wording-clarity-audit/artifact.json");
  expect(existsSync(manifestPath)).toBe(true);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  expect(manifest.slug).toBe("wording-clarity-audit");
  expect(manifest.pages[0].kind).toBe("prototype");
  expect(manifest.pages[0].device).toBe("none");
});

test("publish knows the summary every starter comes with, so it can say it's still there", async () => {
  const box = sandbox();
  const starters = [
    ...ARTIFACT_TYPES.map((type) => ["--type", type]),
    ...Object.keys(TEMPLATES).map((name) => ["--template", name]),
  ];
  for (const flags of starters) {
    const dir = mkdtempSync(join(tmpdir(), "artifacts-init-"));
    expect((await cli(["init", "x", ...flags], box.env, dir)).code).toBe(0);
    const { summary } = JSON.parse(readFileSync(join(dir, ".artifacts/work/x/artifact.json"), "utf8"));
    expect([flags[1], isStarterSummary(summary)]).toEqual([flags[1], true]);
  }
  expect(isStarterSummary("Six studies; gouache won.")).toBe(false);
  expect(isStarterSummary(undefined)).toBe(false);
}, 30_000);
