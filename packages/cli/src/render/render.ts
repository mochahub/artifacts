import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type BlockRecord,
  DEFAULT_ORG_SETTINGS,
  type FrameRecord,
  type Manifest,
  type PageCover,
  type PageRecord,
  PROTOTYPE_COVER,
  type Theme,
} from "@artifacts/schema";
import { articleRecords, buildArticle, mermaidSources } from "@artifacts/schema/article";
import { fontFaceCss, fontPath, themeCss } from "@artifacts/schema/theme-css";
import type { Caller } from "../../../sandbox/src/index.js";
import type { LocalBrand } from "../brand/cache.ts";
import { asBun } from "../bun.ts";
import { type BuildMeta, outsideInput } from "../bundle/inputs.ts";
import {
  articleHtmlPath,
  BACKEND_BUNDLE,
  BRAND_FONTS,
  boardShell,
  CONTACT_SHEET,
  FIXTURE_DATA,
  livePage,
  MANIFEST,
  OG_IMAGE,
  RENDER_DIR,
  TYPES,
  typeOf,
  upTo,
} from "../bundle/layout.ts";
import { sha256 } from "../hash.ts";
import type { Problem } from "../lint/problem.ts";
import { CliError, type Output } from "../output.ts";
import { ensureHelper, playwrightCommand } from "./install.ts";

const GAP = 80;
/** Who a backend serves during a render: a member who can't write, so renders never depend on saved data. */
const PREVIEW_CALLER: Caller = {
  id: "preview",
  name: "Preview",
  kind: "member",
  canComment: false,
  isPublisher: false,
};

export type BundleFile = { path: string; hash: string; size: number; type: string; source: string };

export type RenderResult = {
  backendHash: string | null;
  files: Map<string, BundleFile>;
  /** Render blobs, by hash, not listed in the version's files. */
  renders: Map<string, string>;
  pages: PageRecord[];
  frames: FrameRecord[];
  blocks: BlockRecord[];
  problems: Problem[];
  contactSheet: string;
};

type HelperFrame = {
  id: string;
  device: string;
  title: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  live: boolean;
  html: string | null;
  contentHash: string;
  renders: FrameRecord["renders"];
};
type HelperResult = {
  boards: { key: string; pageKey: string; frames: HelperFrame[] }[];
  problems: Problem[];
  mermaid: Record<string, string>;
  images: Record<string, string>;
  og: string;
  covers: Record<string, PageCover>;
};

const isWebp = (body: Uint8Array) =>
  body.length > 12 &&
  Buffer.from(body.subarray(0, 4)).toString() === "RIFF" &&
  Buffer.from(body.subarray(8, 12)).toString() === "WEBP";

/** Lowest first: a template's look, then the org's brand, then what the artifact says. */
function resolveTheme(manifest: Manifest, brand?: Pick<LocalBrand, "theme"> | null): Theme | undefined {
  const layers = [manifest.templateTheme, brand?.theme, manifest.theme].filter(
    (layer): layer is Theme => layer !== undefined,
  );
  if (layers.length === 0) return undefined;
  return layers.reduce((merged, layer) => ({
    ...merged,
    ...layer,
    neutrals: { ...merged.neutrals, ...layer.neutrals },
    neutralsDark: { ...merged.neutralsDark, ...layer.neutralsDark },
  }));
}

function fixtures(root: string) {
  const path = join(root, FIXTURE_DATA);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

const MAX_BACKEND = 1024 * 1024;

/** One ES module with no imports (05). Macros are off, because they run while it's built. */
export function bundleBackend(root: string, src: string, outDir: string) {
  const path = join(outDir, BACKEND_BUNDLE);
  const meta = join(outDir, "backend-meta.json");
  const build = asBun([
    "build",
    join(root, src),
    "--no-macros",
    "--target=browser",
    "--format=esm",
    "--minify",
    `--outfile=${path}`,
    `--metafile=${meta}`,
  ]);
  if (!build.success) throw new CliError(`The backend didn't bundle:\n${build.stderr.toString()}`);
  const outside = outsideInput(root, JSON.parse(readFileSync(meta, "utf8")) as BuildMeta);
  if (outside) {
    rmSync(path);
    throw new CliError(`✗ files/outside  ${outside}`);
  }
  return path;
}

/** What the sandbox would refuse anyway, found before publishing (07). */
function backendProblems(source: string): Problem[] {
  const problems: Problem[] = [];
  if (Buffer.byteLength(source) > MAX_BACKEND) {
    problems.push({ rule: "backend/size", severity: "error", message: "The bundled backend is over 1 MB." });
  }
  const banned: [RegExp, string][] = [
    [/\bfetch\s*\(/, "fetch"],
    [/\bWebSocket\b/, "WebSocket"],
    [/\bXMLHttpRequest\b/, "XMLHttpRequest"],
    [/\bset(Timeout|Interval)\s*\(/, "timers"],
    [/\bconnect\s*\(/, "connect()"],
    [/\bimport\s*\(/, "import()"],
    [/\brequire\s*\(/, "require()"],
    [/^\s*import\s/m, "imports that aren't bundled"],
    [/\bprocess\.(env|exit|argv)\b/, "process"],
  ];
  // The handler is itself called `fetch`: only calls count, not `fetch(request, env) {`.
  const calls = source.replace(/\bfetch\s*\([^()]*\)\s*\{/g, "");
  for (const [pattern, name] of banned) {
    if (pattern.test(calls)) {
      problems.push({
        rule: "backend/network",
        severity: "error",
        message: `The backend uses ${name}, which the sandbox doesn't have.`,
      });
    }
  }
  return problems;
}

function runHelper<T = HelperResult>(job: Record<string, unknown>, out: Output): T {
  const dir = ensureHelper(out);
  const jobPath = join(job.out as string, "job.json");
  writeFileSync(jobPath, JSON.stringify(job));
  const result = asBun([join(dir, "render.mjs"), jobPath]);
  if (!result.success) {
    const error = result.stderr.toString();
    // Playwright's own advice would install another version's browser, somewhere else.
    if (error.includes("Executable doesn't exist")) {
      throw new CliError(
        `WebKit isn't where it was installed. Put it back with:\n${playwrightCommand("install webkit")}`,
      );
    }
    throw new CliError(`Rendering failed:\n${error}`);
  }
  return JSON.parse(readFileSync(join(job.out as string, "result.json"), "utf8"));
}

type Prototype = { key: string; src: string };

/** Capture published files without running lint, rebuilding them, or making any other renders. */
export function captureCovers(
  root: string,
  outDir: string,
  prototypes: Prototype[],
  files: Record<string, string>,
  out: Output,
  backend?: string,
) {
  return runHelper<Pick<HelperResult, "covers" | "problems">>(
    {
      root,
      out: outDir,
      coverOnly: true,
      coverViewport: PROTOTYPE_COVER,
      coverFiles: files,
      prototypes,
      fixtures: fixtures(root),
      types: TYPES,
      backend: backend
        ? { path: join(root, backend), caller: PREVIEW_CALLER, limits: DEFAULT_ORG_SETTINGS.limits }
        : null,
    },
    out,
  );
}

/** Renders everything (05): frames, articles, images, the contact sheet and the OG image. */
export function render(
  root: string,
  manifest: Manifest,
  bundle: Map<string, string>,
  options: { lint: boolean; brand?: LocalBrand | null; covers?: boolean },
  out: Output,
): RenderResult {
  const outDir = join(root, RENDER_DIR);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const contactSheet = join(root, CONTACT_SHEET);
  rmSync(contactSheet, { force: true }); // With no frames nothing replaces it.

  const boards = manifest.pages.flatMap((page) =>
    page.kind === "canvas"
      ? page.boards.map((board) => ({
          key: board.id,
          pageKey: page.id,
          src: board.src,
          shell: boardShell(board.src, board.id),
          up: upTo(dirname(board.src)),
          styles: page.styles,
          scripts: page.scripts,
        }))
      : [],
  );
  const mermaid = manifest.pages.flatMap((page) =>
    page.kind === "article" ? mermaidSources(readFileSync(join(root, page.src), "utf8")) : [],
  );
  // Not one an earlier publish already made WebP: a pulled picture would lose detail each time it goes round.
  const heavy = [...bundle.entries()]
    .filter(([path, absolute]) => /\.(png|jpe?g)$/i.test(path) && Bun.file(absolute).size > 500 * 1024)
    .filter(([, absolute]) => !isWebp(readFileSync(absolute)))
    .map(([path]) => path);

  const merged = resolveTheme(manifest, options.brand);
  // Fonts ship in the bundle, so each page finds them by a path that depends on its folder.
  const fonts = (options.brand?.fonts ?? []).filter((font) => options.brand?.fontFiles.has(font.hash));
  const fontDir = join(root, BRAND_FONTS);
  for (const font of fonts) {
    mkdirSync(fontDir, { recursive: true });
    copyFileSync(options.brand?.fontFiles.get(font.hash) as string, join(root, fontPath(font)));
  }
  const themeWith = (up: string) => `${fontFaceCss(fonts, up)}\n${themeCss(merged)}`.trim();
  const theme = themeWith("{{up}}");
  const backendPath = manifest.backend ? bundleBackend(root, manifest.backend.src, outDir) : null;
  const prototypes = options.covers
    ? manifest.pages.flatMap((page) => (page.kind === "prototype" ? [{ key: page.id, src: page.src }] : []))
    : [];

  const helper = runHelper(
    {
      root,
      backend: backendPath
        ? { path: backendPath, caller: PREVIEW_CALLER, limits: DEFAULT_ORG_SETTINGS.limits }
        : null,
      boards,
      prototypes,
      coverViewport: PROTOTYPE_COVER,
      coverFiles: Object.fromEntries([...bundle.keys()].map((path) => [path, typeOf(path)])),
      mermaid,
      images: heavy,
      out: outDir,
      lint: options.lint,
      fixtures: fixtures(root),
      types: TYPES,
      theme,
      contactSheet,
      title: manifest.title,
    },
    out,
  );

  const problems: Problem[] = [...helper.problems];
  const files = new Map<string, BundleFile>();
  for (const [path, absolute] of bundle) {
    const converted = helper.images[path];
    const source = converted ? join(outDir, `${converted}.webp`) : absolute;
    const body = readFileSync(source);
    files.set(path, {
      path,
      hash: converted ?? sha256(body),
      size: body.length,
      // A converted image keeps its path, so a pulled one is still WebP under its old name.
      type: converted || isWebp(body) ? "image/webp" : typeOf(path),
      source,
    });
  }
  const addGenerated = (path: string, body: string | Uint8Array, type: string) => {
    const source = join(outDir, sha256(body));
    writeFileSync(source, body);
    files.set(path, { path, hash: sha256(body), size: Buffer.byteLength(body), type, source });
  };

  for (const font of fonts) {
    const path = fontPath(font);
    const source = join(root, path);
    files.set(path, {
      path,
      hash: font.hash,
      size: statSync(source).size,
      type: `font/${font.format}`,
      source,
    });
  }

  // Stored with each version, so `artifacts pull` can give back what was published (05).
  addGenerated(MANIFEST, readFileSync(join(root, MANIFEST)), "application/json");

  let backendHash: string | null = null;
  if (backendPath) {
    const body = readFileSync(backendPath);
    backendHash = sha256(body);
    files.set(BACKEND_BUNDLE, {
      path: BACKEND_BUNDLE,
      hash: backendHash,
      size: body.length,
      type: "text/javascript",
      source: backendPath,
    });
    problems.push(...backendProblems(body.toString()));
  }

  const renders = new Map<string, string>();
  const frames: FrameRecord[] = [];
  const frameHashes = new Map<string, string>();
  const boardRecords = new Map<string, NonNullable<PageRecord["meta"]["boards"]>>();
  const offsets = new Map<string, number>();

  for (const board of helper.boards) {
    const definition = boards.find((b) => b.key === board.key && b.pageKey === board.pageKey);
    if (!definition) continue;
    const left = Math.min(...board.frames.map((f) => f.x));
    const top = Math.min(...board.frames.map((f) => f.y));
    const right = Math.max(...board.frames.map((f) => f.x + f.w));
    const bottom = Math.max(...board.frames.map((f) => f.y + f.h));
    const origin = offsets.get(board.pageKey) ?? 0;
    offsets.set(board.pageKey, origin + (right - left) + GAP);
    const manifestPage = manifest.pages.find((page) => page.id === board.pageKey);
    const manifestBoard =
      manifestPage?.kind === "canvas" ? manifestPage.boards.find((b) => b.id === board.key) : undefined;
    const list = boardRecords.get(board.pageKey) ?? [];
    list.push({
      key: board.key,
      title: manifestBoard?.title ?? board.key,
      subtitle: manifestBoard?.subtitle,
      x: origin,
      y: 0,
      w: right - left,
      h: bottom - top,
    });
    boardRecords.set(board.pageKey, list);

    for (const frame of board.frames) {
      for (const hash of Object.values(frame.renders)) renders.set(hash, join(outDir, `${hash}.webp`));
      frameHashes.set(`${board.pageKey}/${board.key}/${frame.id}`, frame.renders["2x"]);
      let livePath: string | null = null;
      if (frame.live && frame.html) {
        const up = upTo(dirname(definition.src));
        livePath = livePage(definition.src, frame.id);
        addGenerated(
          livePath,
          `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${definition.styles.map((path) => `<link rel="stylesheet" href="${up}${path}">`).join("\n")}
${definition.scripts.map((path) => `<script src="${up}${path}"></script>`).join("\n")}
<style>html,body{margin:0}</style>${theme ? `<style>${themeWith(up)}</style>` : ""}</head><body>${frame.html}</body></html>`,
          "text/html",
        );
      }
      frames.push({
        pageKey: board.pageKey,
        boardKey: board.key,
        frameKey: frame.id,
        title: frame.title,
        device: frame.device,
        x: origin + frame.x - left,
        y: frame.y - top,
        w: frame.w,
        h: frame.h,
        contentHash: frame.contentHash,
        renders: frame.renders,
        livePath,
      });
    }
  }

  const blocks: BlockRecord[] = [];
  const pages: PageRecord[] = [];
  const { accent, font, display, radius } = merged ?? {};
  const articleTheme =
    accent || font || display || radius !== undefined
      ? {
          ...(accent ? { accent } : {}),
          ...(font ? { font } : {}),
          ...(display ? { display } : {}),
          ...(radius === undefined ? {} : { radius }),
        }
      : null;
  manifest.pages.forEach((page, position) => {
    const title = "title" in page ? (page.title ?? null) : null;
    const group = "group" in page ? (page.group ?? null) : null;
    if (page.kind === "article") {
      const built = buildArticle({
        project: manifest.project,
        path: page.src,
        source: readFileSync(join(root, page.src), "utf8"),
        readFile: (path) => readFileSync(join(root, path), "utf8"),
        blobHash: (path) => files.get(path)?.hash,
        frameHash: (ref) => frameHashes.get(ref),
        mermaid: new Map(Object.entries(helper.mermaid)),
      });
      problems.push(...built.problems);
      const htmlPath = articleHtmlPath(page.id);
      addGenerated(htmlPath, built.html, "text/html; charset=utf-8");
      const article = articleRecords(built, {
        id: page.id,
        title: title ?? built.outline[0]?.title ?? page.id,
        group,
        position,
        htmlHash: files.get(htmlPath)?.hash,
        theme: articleTheme,
      });
      pages.push(article.page);
      blocks.push(...article.blocks);
    } else if (page.kind === "canvas") {
      pages.push({
        key: page.id,
        kind: "canvas",
        title: title ?? page.id,
        group,
        position,
        meta: { boards: boardRecords.get(page.id) ?? [] },
      });
    } else if (page.kind === "prototype") {
      const cover = helper.covers[page.id];
      if (cover) renders.set(cover.hash, join(outDir, `${cover.hash}.webp`));
      pages.push({
        key: page.id,
        kind: "prototype",
        title: title ?? page.id,
        group: null,
        position,
        meta: { device: page.device, livePath: page.src, ...(cover ? { cover } : {}) },
      });
    } else {
      pages.push({
        key: page.id,
        kind: "gallery",
        title: page.title ?? page.id,
        group: null,
        position,
        meta: {
          items: page.items.map((item) => ({
            hash: files.get(item.src)?.hash as string,
            type: files.get(item.src)?.type,
            caption: item.caption,
          })),
        },
      });
    }
  });

  const og = helper.og;
  const ogBody = readFileSync(join(outDir, `${og}.webp`));
  files.set(OG_IMAGE, {
    path: OG_IMAGE,
    hash: og,
    size: ogBody.length,
    type: "image/webp",
    source: join(outDir, `${og}.webp`),
  });

  return { files, renders, pages, frames, blocks, problems, contactSheet, backendHash };
}
