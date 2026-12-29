import { isBundlePath, isGenerated, type WikiMeta } from "@artifacts/schema";
import type { versions } from "../db/schema.ts";
import { ApiError } from "../http/errors.ts";

export type VersionFiles = (typeof versions.$inferSelect)["files"];

export const SOURCE_PREFIX = "source/";
export const ORIGINAL_CONTENT_TYPE = "application/octet-stream";

export const ALLOWED_SOURCE_EXTENSIONS = [".txt", ".md", ".pdf", ".html"] as const;
export type SourceExtension = (typeof ALLOWED_SOURCE_EXTENSIONS)[number];
const ALLOWED_EXT_SET = new Set<string>(ALLOWED_SOURCE_EXTENSIONS);
const TEXT_EXT_SET = new Set<SourceExtension>([".txt", ".md"]);

/** Names that tools or agents act on if `artifacts pull` writes them into a folder (left-out.ts). */
const ACTED_ON = new Set([
  "lint.rules.js",
  "bunfig.toml",
  "head",
  "agents.md",
  "agents.override.md",
  "claude.md",
  "claude.local.md",
  "gemini.md",
]);

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

const folded = (name: string) =>
  name
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toUpperCase()
    .toLowerCase()
    .replace(/(:.*|[. ]+)$/, "");

export const isTextSourceExtension = (ext: SourceExtension) => TEXT_EXT_SET.has(ext);

/** A single file directly under `source/`, with no nested path. */
export const isSourceOriginalPath = (path: string) =>
  path.startsWith(SOURCE_PREFIX) &&
  path.length > SOURCE_PREFIX.length &&
  !path.slice(SOURCE_PREFIX.length).includes("/");

export function sourceOriginalEntries(files: VersionFiles) {
  return Object.entries(files)
    .filter(([path]) => isSourceOriginalPath(path))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

export function findSourceOriginal(files: VersionFiles) {
  const first = sourceOriginalEntries(files)[0];
  if (!first) return null;
  const [path, file] = first;
  const raw = path.slice(SOURCE_PREFIX.length);
  const name = ALLOWED_EXT_SET.has(raw.slice(raw.lastIndexOf(".")).toLowerCase())
    ? safeOriginalFilename(raw).name
    : "source.bin";
  return { path, name, file };
}

/**
 * Chooses a single filename that `artifacts pull` can safely write under `source/` with an allowed
 * extension, and that is safe in a quoted `Content-Disposition` filename parameter.
 */
export function safeOriginalFilename(rawName: string): { name: string; ext: SourceExtension } {
  const base = rawName.split(/[/\\]/).at(-1) ?? "";
  const dot = base.lastIndexOf(".");
  if (dot < 0) {
    throw new ApiError("invalid", "Only .txt, .md, .pdf and .html files are supported.");
  }
  const ext = base.slice(dot).toLowerCase();
  if (!ALLOWED_EXT_SET.has(ext)) {
    throw new ApiError("invalid", "Only .txt, .md, .pdf and .html files are supported.");
  }
  const typedExt = ext as SourceExtension;
  let stem = base
    .slice(0, dot)
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/\p{Cc}/gu, "")
    .replace(/[^A-Za-z0-9._ -]/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/ {2,}/g, " ")
    .replace(/-{2,}/g, "-")
    .replace(/^[.\s-]+/, "")
    .replace(/[.\s-]+$/, "")
    .slice(0, 80)
    .replace(/[.\s-]+$/, "");
  if (!stem) stem = "source";

  let name = `${stem}${typedExt}`;
  const path = () => `${SOURCE_PREFIX}${name}`;
  const unsafe = (candidate: string) => {
    const fold = folded(candidate);
    return (
      !fold ||
      fold.startsWith(".") ||
      ACTED_ON.has(fold) ||
      WINDOWS_RESERVED.test(candidate) ||
      !isBundlePath(`${SOURCE_PREFIX}${candidate}`) ||
      isGenerated(`${SOURCE_PREFIX}${candidate}`)
    );
  };
  if (unsafe(name)) {
    name = `source-${stem.slice(0, 73).replace(/[.\s-]+$/, "")}${typedExt}`;
  }
  if (unsafe(name) || !isSourceOriginalPath(path())) {
    name = `source${typedExt}`;
  }
  return { name, ext: typedExt };
}

/**
 * Keeps a wiki source's exact original under `source/<name>` across republishes (17): a republish that
 * would replace, remove, or add a competing original is rejected, and a matching original keeps its
 * `application/octet-stream` media type regardless of what the client declared.
 */
export function preserveSourceOriginals(
  base: { wiki: WikiMeta | null; files: VersionFiles } | undefined,
  incoming: VersionFiles,
) {
  if (base?.wiki?.role !== "source") return;
  const originals = sourceOriginalEntries(base.files);
  const allowed = new Set(originals.map(([path]) => path));
  for (const [path, prior] of originals) {
    const next = incoming[path];
    if (!next || next.hash !== prior.hash || next.size !== prior.size) {
      throw new ApiError("conflict", "This publish would replace or remove the source's original file.");
    }
    incoming[path] = { ...prior, type: ORIGINAL_CONTENT_TYPE };
  }
  for (const path of Object.keys(incoming)) {
    if (path.startsWith(SOURCE_PREFIX) && !allowed.has(path)) {
      throw new ApiError("conflict", "This publish would replace or remove the source's original file.");
    }
  }
}
