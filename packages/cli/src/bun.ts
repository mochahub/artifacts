import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { home } from "./config.ts";

/** The CLI's own folder for the renderer and what it needs (07). */
export const helperDir = () =>
  resolve(process.env.ARTIFACTS_HELPER_DIR ?? join(home(), ".artifacts/playwright"));

/**
 * Spawns this binary as Bun (07), so nobody needs Bun or Node installed. It always starts in the helper folder,
 * because Bun obeys the bunfig.toml and .env of the folder it starts in, and an artifact's files are another
 * person's. Paths in `args` are absolute, or inside the helper folder.
 */
export function asBun(args: string[]) {
  const cwd = helperDir();
  mkdirSync(cwd, { recursive: true });
  // What runs here is npm packages and the page code they render, which have no use for the token.
  const { ARTIFACTS_TOKEN: _token, ...rest } = process.env;
  return Bun.spawnSync([process.execPath, ...args], {
    cwd,
    env: { ...rest, BUN_BE_BUN: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
}
