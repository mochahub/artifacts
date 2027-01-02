import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, sep } from "node:path";
import { type Manifest, normalizeTrustedOrigin } from "@artifacts/schema";
import { cleanUrl, remarkBlockDirectives } from "@artifacts/schema/article";
import { init, parse as parseModule } from "es-module-lexer";
import { Parser } from "htmlparser2";
import postcss from "postcss";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import type { Problem } from "../lint/problem.ts";
import { FIXTURE_DATA, FIXTURE_FILES, MANIFEST } from "./layout.ts";

export type Crawled = { files: Map<string, string>; problems: Problem[]; prototypeFiles: Set<string> };

type Ref = { ref: string; trusted: boolean };

/** Exact HTTPS origin of a full URL (`https://host[:port]/...`), or null. */
export function trustedUrlOrigin(reference: string): string | null {
  const trimmed = reference.trim();
  if (!/^https:\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return normalizeTrustedOrigin(url.origin);
  } catch {
    return null;
  }
}

const URL_ATTRS: Record<string, string[]> = {
  img: ["src", "srcset"],
  source: ["src", "srcset"],
  script: ["src"],
  link: ["href"],
  video: ["src", "poster"],
  audio: ["src"],
  track: ["src"],
  iframe: ["src"],
  image: ["href"],
  use: ["href"],
};
/** HTML attributes whose fetches live under `img-src` or `media-src` (never scripts, styles or iframes). */
const MEDIA_TAGS = new Set(["img", "source", "video", "audio", "track", "image"]);
const IMAGE_CSS_PROPS = new Set([
  "background",
  "background-image",
  "border-image",
  "border-image-source",
  "list-style",
  "list-style-image",
  "mask",
  "mask-image",
  "-webkit-mask-image",
  "content",
  "cursor",
  "shape-outside",
]);

/** What a reference is: nothing to follow, a problem, or a path in the bundle. */
function classify(reference: string): "skip" | "absolute" | "relative" {
  const url = reference.trim();
  if (!url || url.startsWith("#") || /^(data|blob|about|mailto|tel|javascript):/i.test(url)) return "skip";
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//") || url.startsWith("/")) return "absolute";
  return "relative";
}

function htmlRefs(html: string) {
  const refs: Ref[] = [];
  const links: string[] = [];
  let inStyle = false;
  const css: string[] = [];
  const scripts: string[] = [];
  let scriptDepth = 0;
  let inlineModule = "";
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if ((name === "a" || name === "area") && attrs.href) links.push(attrs.href);
        const trusted = MEDIA_TAGS.has(name);
        for (const attr of URL_ATTRS[name] ?? []) {
          const value = attrs[attr];
          if (!value) continue;
          if (attr === "srcset")
            refs.push(
              ...value.split(",").map((part) => ({ ref: part.trim().split(/\s+/)[0] ?? "", trusted })),
            );
          else refs.push({ ref: value, trusted });
        }
        if (attrs.style) css.push(`x{${attrs.style}}`);
        if (name === "style") inStyle = true;
        if (name === "script" && !attrs.src) {
          scriptDepth += 1;
          inlineModule = "";
        }
      },
      ontext(text) {
        if (inStyle) css.push(text);
        if (scriptDepth > 0) inlineModule += text;
      },
      onclosetag(name) {
        if (name === "style") inStyle = false;
        if (name === "script" && scriptDepth > 0) {
          scriptDepth -= 1;
          scripts.push(inlineModule);
        }
      },
    },
    { decodeEntities: true, lowerCaseTags: true },
  );
  parser.write(html);
  parser.end();
  return { refs, links, css, scripts };
}

function cssRefs(css: string): Ref[] {
  const refs: Ref[] = [];
  let root: postcss.Root;
  try {
    root = postcss.parse(css);
  } catch {
    return refs;
  }
  const take = (value: string, trusted: boolean) => {
    for (const match of value.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g))
      refs.push({ ref: match[2] as string, trusted });
  };
  root.walkAtRules("import", (rule) => {
    const quoted = /^(['"])(.*?)\1/.exec(rule.params.trim());
    if (quoted) refs.push({ ref: quoted[2] as string, trusted: false });
    else take(rule.params, false);
  });
  root.walkDecls((decl) => {
    const inFontFace = decl.parent?.type === "atrule" && (decl.parent as postcss.AtRule).name === "font-face";
    take(decl.value, !inFontFace && IMAGE_CSS_PROPS.has(decl.prop.toLowerCase()));
  });
  return refs;
}

function jsRefsTagged(js: string): Ref[] {
  const refs: Ref[] = [];
  try {
    const [imports] = parseModule(js);
    for (const entry of imports) {
      // A template literal comes back as a glob, which names no one file.
      if ("glob" in entry && entry.glob) continue;
      if (entry.specifier) refs.push({ ref: entry.specifier, trusted: false });
    }
  } catch {}
  for (const match of js.matchAll(/\bfetch\(\s*(['"`])([^'"`$]+)\1/g)) {
    // `api/…` is the artifact's backend, not a file in the bundle (05).
    if (!/^(\.\/)?api\//.test(match[2] as string)) refs.push({ ref: match[2] as string, trusted: true });
  }
  return refs;
}

export function jsRefs(js: string): string[] {
  return jsRefsTagged(js).map((entry) => entry.ref);
}

function markdownRefs(markdown: string): string[] {
  const tree = unified().use(remarkParse).use(remarkGfm).use(remarkBlockDirectives).parse(markdown);
  const refs: string[] = [];
  visit(tree, "image", (node) => {
    refs.push(node.url);
  });
  visit(tree, (node) => {
    const directive = node as { type: string; name?: string; attributes?: Record<string, string> };
    if (directive.type.endsWith("Directive") && directive.name === "chart" && directive.attributes?.src) {
      refs.push(directive.attributes.src);
    }
  });
  return refs;
}

const BACKEND_EXTENSIONS = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.js"];

/**
 * A backend's own source, relative imports included. The minified module is what runs, but with no copy
 * in git this is the only one left, and `artifacts pull` has to be able to give it back.
 */
export function backendSources(root: string, src: string) {
  const transpiler = new Bun.Transpiler({ loader: "tsx" });
  const found = new Set<string>();
  const queue = [src];
  while (queue.length > 0) {
    const path = queue.shift() as string;
    if (found.has(path) || !existsSync(join(root, path))) continue;
    found.add(path);
    let imports: { path: string }[] = [];
    try {
      imports = transpiler.scanImports(readFileSync(join(root, path), "utf8"));
    } catch {}
    for (const entry of imports) {
      if (!entry.path.startsWith(".")) continue;
      const base = normalize(join(dirname(path), entry.path))
        .split(sep)
        .join("/");
      if (base.startsWith("../")) continue;
      const hit = BACKEND_EXTENSIONS.map((extension) => `${base}${extension}`).find(
        (candidate) => existsSync(join(root, candidate)) && statSync(join(root, candidate)).isFile(),
      );
      if (hit) queue.push(hit);
    }
  }
  return [...found];
}

/** Every file the manifest reaches, and what's wrong with the references on the way (05). */
export async function crawl(
  root: string,
  manifest: Manifest,
  trustedOrigins: ReadonlySet<string> = new Set(),
): Promise<Crawled> {
  await init;
  const realRoot = realpathSync(root) + sep;
  const files = new Map<string, string>();
  const prototypeFiles = new Set<string>();
  const problems: Problem[] = [];
  const queue: { path: string; from: string; prototype: boolean }[] = [];

  const add = (
    reference: string,
    from: string,
    relativeTo: string,
    prototype = false,
    allowTrusted = false,
  ) => {
    const kind = classify(reference);
    if (kind === "skip") return;
    if (kind === "absolute") {
      if (prototype && allowTrusted) {
        const origin = trustedUrlOrigin(reference);
        if (origin && trustedOrigins.has(origin)) return;
      }
      problems.push({
        rule: "files/absolute",
        severity: "error",
        file: from,
        message: `${from} refers to ${reference}. Ship it in the bundle and use a relative path.`,
      });
      return;
    }
    const path = normalize(join(relativeTo, cleanUrl(reference)))
      .split(sep)
      .join("/");
    if (path.startsWith("../") || path === "..") {
      problems.push({
        rule: "files/outside",
        severity: "error",
        file: from,
        message: `${from} refers to ${reference}, outside the folder artifact.json is in.`,
      });
      return;
    }
    queue.push({ path, from, prototype });
  };

  const inFolder = (relativeTo: string, reference: string) =>
    normalize(join(relativeTo, cleanUrl(reference)))
      .split(sep)
      .join("/");

  /**
   * A link someone follows, not a file the page loads. Only a free-form page's links are followed, and
   * those of the files it links to: a board is a picture of a product, and its links go nowhere. A link
   * to another file of the artifact publishes that file. Another site, a path from the viewer's root, the
   * backend and a page's own id are not files. A link to nothing is a warning, since the page still works.
   */
  const pageIds = new Set(manifest.pages.map((page) => page.id));
  const linked = new Set(
    manifest.pages.flatMap((page) => (page.kind === "prototype" ? [inFolder("", page.src)] : [])),
  );
  const followed = new Set<string>();
  const addLink = (reference: string, from: string, relativeTo: string) => {
    if (classify(reference) !== "relative" || /^(\.\/)?api\//.test(reference.trim())) return;
    if (!cleanUrl(reference)) return;
    const path = inFolder(relativeTo, reference);
    const absolute = join(root, path);
    const outside = path.startsWith("../") || path === "..";
    if (outside || !existsSync(absolute) || !statSync(absolute).isFile()) {
      if (!outside && pageIds.has(path)) return;
      problems.push({
        rule: "links/missing",
        severity: "warning",
        file: from,
        message: `${from} links to ${reference}, which is no file or page of this artifact, so the link opens nothing.`,
      });
      return;
    }
    linked.add(path);
    prototypeFiles.add(path);
    if (files.has(path)) follow(path);
    else queue.push({ path, from, prototype: true });
  };
  function follow(path: string) {
    if (followed.has(path) || !/\.html?$/i.test(path)) return;
    followed.add(path);
    const { links } = htmlRefs(readFileSync(join(root, path), "utf8"));
    for (const link of links) addLink(link, path, dirname(path));
  }

  for (const page of manifest.pages) {
    if (page.kind === "article" || page.kind === "prototype")
      add(page.src, MANIFEST, "", page.kind === "prototype");
    if (page.kind === "canvas") {
      for (const board of page.boards) add(board.src, MANIFEST, "");
      for (const path of [...page.styles, ...page.scripts]) add(path, MANIFEST, "");
    }
    if (page.kind === "gallery") for (const item of page.items) add(item.src, MANIFEST, "");
  }
  if (existsSync(join(root, FIXTURE_DATA)))
    queue.push({ path: FIXTURE_DATA, from: "fixtures", prototype: false });
  // Renders read these, so a pulled working folder needs them to come out the same.
  if (existsSync(join(root, FIXTURE_FILES))) {
    for (const entry of readdirSync(join(root, FIXTURE_FILES), { recursive: true, encoding: "utf8" })) {
      const path = `${FIXTURE_FILES}/${entry.split(sep).join("/")}`;
      if (statSync(join(root, path)).isFile()) queue.push({ path, from: "fixtures", prototype: false });
    }
  }

  while (queue.length > 0) {
    const { path, from, prototype } = queue.shift() as { path: string; from: string; prototype: boolean };
    if (files.has(path)) {
      if (prototype) prototypeFiles.add(path);
      continue;
    }
    const absolute = join(root, path);
    if (!existsSync(absolute) || !statSync(absolute).isFile()) {
      problems.push({
        rule: "files/missing",
        severity: "error",
        file: from,
        message: `${from} refers to ${path}, which doesn't exist.`,
      });
      continue;
    }
    // A symlink in a cloned repo could point at ~/.ssh or .env, and publishing would upload what it reaches.
    const real = realpathSync(absolute);
    if (!real.startsWith(realRoot)) {
      problems.push({
        rule: "files/outside",
        severity: "error",
        file: from,
        message: `${path} is a link to a file outside the folder artifact.json is in. Copy the file in instead.`,
      });
      continue;
    }
    files.set(path, absolute);
    if (prototype) prototypeFiles.add(path);
    const dir = dirname(path);
    const extension = extname(path).toLowerCase();
    if (extension === ".html" || extension === ".htm") {
      const { refs, css, scripts } = htmlRefs(readFileSync(absolute, "utf8"));
      for (const { ref, trusted } of refs) add(ref, path, dir, prototype, trusted);
      if (linked.has(path)) follow(path);
      for (const block of css)
        for (const { ref, trusted } of cssRefs(block)) add(ref, path, dir, prototype, trusted);
      for (const block of scripts)
        for (const { ref, trusted } of jsRefsTagged(block))
          if (ref.startsWith(".")) add(ref, path, dir, prototype, trusted);
    } else if (extension === ".css") {
      for (const { ref, trusted } of cssRefs(readFileSync(absolute, "utf8")))
        add(ref, path, dir, prototype, trusted);
    } else if (extension === ".js" || extension === ".mjs") {
      for (const { ref, trusted } of jsRefsTagged(readFileSync(absolute, "utf8")))
        if (classify(ref) !== "skip") add(ref, path, dir, prototype, trusted);
    } else if (extension === ".md") {
      for (const ref of markdownRefs(readFileSync(absolute, "utf8"))) add(ref, path, dir);
    }
  }
  // Not crawled: backend imports follow bundler rules, and its own lint rules look at the bundled module.
  if (manifest.backend) {
    for (const path of backendSources(root, manifest.backend.src)) {
      if (realpathSync(join(root, path)).startsWith(realRoot)) files.set(path, join(root, path));
    }
  }
  return { files, problems, prototypeFiles };
}
