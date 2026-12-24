import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releasesUrl } from "../src/admin.ts";
import { helperDir } from "../src/bun.ts";
import { createOutput } from "../src/output.ts";
import { helperInstalled, playwrightCommand } from "../src/render/install.ts";
import { captureCovers } from "../src/render/render.ts";
import { olderThan } from "../src/version.ts";

describe("versions", () => {
  test("a prerelease comes before its release, and something that isn't a version is never older", () => {
    expect(olderThan("0.2.0-rc.1", "0.2.0")).toBe(true);
    expect(olderThan("0.2.0", "0.2.0-rc.1")).toBe(false);
    expect(olderThan("0.9.0", "0.10.0")).toBe(true);
    expect(olderThan("dev", "0.2.0")).toBe(false);
  });
});

describe("the render helper", () => {
  test("counts as installed only at the versions this CLI pins, as render decides", () => {
    const dir = mkdtempSync(join(tmpdir(), "artifacts-helper-"));
    expect(helperInstalled(dir)).toBe(false);
    writeFileSync(join(dir, ".installed"), "playwright-core@1.0.0");
    expect(helperInstalled(dir)).toBe(false);
  });
});

describe("a render with its browser gone", () => {
  test("says how to put back the version this CLI pins", () => {
    const real = helperDir();
    const dir = mkdtempSync(join(tmpdir(), "artifacts-helper-"));
    copyFileSync(join(real, ".installed"), join(dir, ".installed"));
    for (const name of ["playwright-core", "sharp"]) {
      mkdirSync(join(dir, "node_modules", name), { recursive: true });
      writeFileSync(
        join(dir, "node_modules", name, "index.js"),
        `throw new Error("launch: Executable doesn't exist at /gone"); export const webkit = 1; export default 1;`,
      );
    }
    const before = process.env.ARTIFACTS_HELPER_DIR;
    process.env.ARTIFACTS_HELPER_DIR = dir;
    try {
      const root = mkdtempSync(join(tmpdir(), "artifacts-root-"));
      const run = () => captureCovers(root, root, [], {}, createOutput(true));
      expect(run).toThrow(playwrightCommand("install webkit"));
      expect(playwrightCommand("install webkit")).toStartWith(`  cd ${dir} && `);
    } finally {
      if (before === undefined) delete process.env.ARTIFACTS_HELPER_DIR;
      else process.env.ARTIFACTS_HELPER_DIR = before;
    }
  });
});

describe("where releases come from", () => {
  test("http only on this machine, by the same rule as a server's address", () => {
    const at = (url: string) => {
      process.env.ARTIFACTS_RELEASES_URL = url;
      try {
        return releasesUrl();
      } finally {
        delete process.env.ARTIFACTS_RELEASES_URL;
      }
    };
    expect(at("http://releases.localhost:8080")).toBe("http://releases.localhost:8080");
    expect(() => at("http://releases.example.com")).toThrow("isn't https");
  });
});
