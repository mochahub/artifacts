import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isBundlePath } from "@artifacts/schema";
import type { Problem } from "../lint/problem.ts";
import { BRAND_FONTS, LEFT_OUT, LEFT_OUT_LIST, PROJECT_RULES } from "./layout.ts";

/** Names that a tool or an agent acts on just because the file is there. */
const ACTED_ON = new Map([
  [PROJECT_RULES, "the CLI would run it"],
  ["bunfig.toml", "Bun would obey it"],
  // Git takes a folder with a HEAD for a repository.
  ["head", "it would make its folder a git repository"],
  ["agents.md", "agents would follow it"],
  ["agents.override.md", "agents would follow it"],
  ["claude.md", "agents would follow it"],
  ["claude.local.md", "agents would follow it"],
  ["gemini.md", "agents would follow it"],
]);

/** A name as a disk may compare it: any case, compatible letters, no invisible ones, no trailing dots or spaces. */
const folded = (name: string) =>
  name
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toUpperCase()
    .toLowerCase()
    .replace(/(:.*|[. ]+)$/, "");

/** Why a published file can't be written to someone's disk under its own name, or null if it can. */
export function refusal(path: string): string | null {
  if (!isBundlePath(path)) return "its path isn't one a bundle can have";
  const parts = path.split("/").map(folded);
  // Tools and agents keep their settings under a dot, and the CLI its own folder.
  if (parts.some((part) => part === "" || part.startsWith("."))) {
    return "tools act on names that start with a dot";
  }
  return ACTED_ON.get(parts.at(-1) as string) ?? null;
}

/** The org's fonts travel in the CLI's own folder (05), and each render puts them back. */
export const isBrandFont = (path: string) => path.startsWith(`${BRAND_FONTS}/`);

type LeftOut = { version: number; files: { path: string; copy: string }[] };

/** Keeps what a pull left out under names nothing acts on, so nobody loses a file they meant to publish. */
export function setAside(
  root: string,
  version: number,
  files: { path: string; hash: string; body: Uint8Array }[],
) {
  const wanted = files.filter(({ path }) => isBundlePath(path));
  if (wanted.length === 0) return;
  mkdirSync(join(root, LEFT_OUT), { recursive: true });
  const list: LeftOut = { version, files: [] };
  for (const { path, hash, body } of wanted) {
    const copy = `${LEFT_OUT}/${hash.slice(0, 16)}`;
    writeFileSync(join(root, copy), body);
    list.files.push({ path, copy });
  }
  writeFileSync(join(root, LEFT_OUT_LIST), `${JSON.stringify(list, null, 2)}\n`);
}

/** A file the pulled version had and the next one won't, because the pull left it out. */
export function leftOutProblems(root: string, files: { has(path: string): boolean }): Problem[] {
  const list = join(root, LEFT_OUT_LIST);
  if (!existsSync(list)) return [];
  const { version, files: left } = JSON.parse(readFileSync(list, "utf8")) as LeftOut;
  return left
    .filter(({ path }) => !files.has(path))
    .map(({ path, copy }) => ({
      rule: "files/left-out",
      severity: "warning",
      file: path,
      message: `v${version} has ${JSON.stringify(path)}, which pull left out (${refusal(path)}), so the next version won't have it. To keep it, read ${copy}, then copy it back to that name, or to another one and change what refers to it.`,
    }));
}
