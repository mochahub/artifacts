import {
  AddSource,
  type AgentJob,
  ArticleTheme,
  articleHtmlPath,
  MANIFEST,
  RESERVED_SLUGS,
  SOURCE_FILE_MAX,
  SOURCE_TEXT_MAX,
  type SourceAdded,
  WIKI_RULES_SLUG,
  type WikiMeta,
} from "@artifacts/schema";
import { type ArticleOutput, articleRecords, buildArticle, MarkdownTooDeep } from "@artifacts/schema/article";
import { sanitizeArticle } from "@artifacts/schema/sanitize";
import { articleLinks, wikiSlug } from "@artifacts/schema/wiki";
import { and, eq, inArray, sql } from "drizzle-orm";
import { type LoadedProject, toProject, toResource } from "../auth/access.ts";
import type { Caller } from "../auth/caller.ts";
import { can } from "../auth/can.ts";
import { inTx, type OrgRow } from "../db/index.ts";
import { lockArtifact, lockBlobs } from "../db/locks.ts";
import { artifacts, blobs, deliveries, projects } from "../db/schema.ts";
import { dispatchNow } from "../deliveries/dispatcher.ts";
import { jobsOn, queueJob } from "../deliveries/jobs.ts";
import type { Deps } from "../deps.ts";
import { readLimited } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { putBlob, putBlobsIn } from "../publish/blobs.ts";
import { commitVersion } from "../publish/publisher.ts";
import {
  isTextSourceExtension,
  ORIGINAL_CONTENT_TYPE,
  SOURCE_PREFIX,
  safeOriginalFilename,
  type VersionFiles,
} from "./originals.ts";
import { notWiki } from "./service.ts";

const ARTICLE_PAGE = "doc";
const ARTICLE_SRC = "doc.md";
const TEXT_ORIGINAL_NAME = "original.txt";
/** Bounds the multipart body even when chunked: 10 MiB file plus metadata and multipart framing. */
const MULTIPART_MAX_BYTES = SOURCE_FILE_MAX + 64 * 1024;
const LINK_MAX_LENGTH = 2000;
const TITLE_MAX_LENGTH = 120;
const SOURCE_ID_LOCK = 18;

const encode = (text: string) => new TextEncoder().encode(text);

const hasControlChars = (value: string) => /\p{Cc}/u.test(value);
const hasNul = (value: string) => value.includes("\0");

const singleLine = (value: string, max = TITLE_MAX_LENGTH) =>
  value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\p{Cc}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();

/** Backslash-escapes CommonMark ASCII punctuation so text renders literally with no HTML or syntax. */
const escapeMarkdown = (value: string) => value.replace(/([\\`*_[\]{}()<>#+!|~.:-])/g, "\\$1");

function plainParagraphs(text: string): string {
  const normalized = text.replace(/\r\n?|\n/g, "\n");
  const blocks = normalized
    .split(/\n[ \t]*\n+/)
    .map((block) =>
      block
        .split("\n")
        .map((line) => escapeMarkdown(line))
        .join("  \n"),
    )
    .filter((block) => block.trim().length > 0);
  return blocks.join("\n\n");
}

function escapeBlockquote(text: string): string {
  const normalized = text.replace(/\r\n?|\n/g, "\n");
  return normalized
    .split("\n")
    .map((line, index, lines) => {
      const escaped = escapeMarkdown(line);
      const next = lines[index + 1];
      const keepBreak = next !== undefined && line.trim() !== "" && next.trim() !== "";
      return `> ${escaped}${keepBreak ? "  " : ""}`;
    })
    .join("\n");
}

/**
 * Escapes raw HTML tags outside inline code spans so `remark-rehype` keeps them visible as literal text
 * rather than dropping raw HTML nodes. Valid `http(s)://` autolinks are preserved.
 */
function escapeRawHtmlInline(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      let ticks = 0;
      while (line[i + ticks] === "`") ticks += 1;
      const fence = "`".repeat(ticks);
      const close = line.indexOf(fence, i + ticks);
      if (close !== -1) {
        out += line.slice(i, close + ticks);
        i = close + ticks;
        continue;
      }
      out += fence;
      i += ticks;
      continue;
    }
    if (line[i] === "<") {
      const rest = line.slice(i);
      if (/^<(?=[/!?A-Za-z])(?!https?:\/\/[^\s<>]+>)/.test(rest)) {
        out += "\\<";
        i += 1;
        continue;
      }
    }
    out += line[i] as string;
    i += 1;
  }
  return out;
}

const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})/;
const HEADING_LINE = /^ {0,3}#{1,6}(?:\s|$)/;
const SETEXT_LINE = /^ {0,3}(?:=+|-+)\s*$/;
const HR_LINE = /^ {0,3}(?:[-*_][ \t]*){3,}$/;
const LIST_LINE = /^ {0,3}(?:[-*+]\s|\d{1,9}[.)]\s)/;
const DIRECTIVE_LINE = /^ {0,3}:{3,}/;
const TABLE_SEP_LINE = /^\s*\|?[\s:-]+\|[\s|:-]*$/;

const quotePrefix = (line: string) => /^(?: {0,3}>)+/.exec(line)?.[0] ?? "";

/**
 * Prepares source text for Markdown rendering: keeps single line breaks inside paragraphs as hard breaks
 * and escapes raw HTML outside code blocks/spans so raw HTML stays visible as text.
 */
function prepareSourceMarkdown(text: string): string {
  const lines = text.replace(/\r\n?|\n/g, "\n").split("\n");
  const processed: { text: string; inCode: boolean; isTable: boolean }[] = [];
  let fenceChar = "";
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] as string;
    if (fenceChar) {
      processed.push({ text: raw, inCode: true, isTable: false });
      const close = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (close.test(raw)) {
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }
    const open = FENCE_OPEN.exec(raw);
    if (open) {
      const marker = open[2] as string;
      const rest = raw.slice(open[0].length);
      if (!(marker[0] === "`" && rest.includes("`"))) {
        fenceChar = marker[0] as string;
        fenceLen = marker.length;
        processed.push({ text: raw, inCode: true, isTable: false });
        continue;
      }
    }
    const prev = lines[i - 1];
    const next = lines[i + 1];
    const isTable =
      raw.includes("|") &&
      (raw.trimStart().startsWith("|") ||
        TABLE_SEP_LINE.test(raw) ||
        (next !== undefined && TABLE_SEP_LINE.test(next)) ||
        (prev !== undefined && (prev.trimStart().startsWith("|") || TABLE_SEP_LINE.test(prev))));
    processed.push({ text: escapeRawHtmlInline(raw), inCode: false, isTable });
  }

  return processed
    .map((entry, i) => {
      const next = processed[i + 1];
      if (entry.inCode || !next || next.inCode) return entry.text;
      if (entry.isTable || next.isTable) return entry.text;
      if (entry.text.trim() === "" || next.text.trim() === "") return entry.text;
      if (quotePrefix(entry.text) !== quotePrefix(next.text)) return entry.text;
      const strip = (s: string) => s.slice(quotePrefix(s).length).trimStart();
      const curBody = strip(entry.text);
      const nextBody = strip(next.text);
      if (
        HEADING_LINE.test(curBody) ||
        HR_LINE.test(curBody) ||
        DIRECTIVE_LINE.test(curBody) ||
        HEADING_LINE.test(nextBody) ||
        SETEXT_LINE.test(nextBody) ||
        HR_LINE.test(nextBody) ||
        LIST_LINE.test(nextBody) ||
        DIRECTIVE_LINE.test(nextBody) ||
        entry.text.endsWith("  ") ||
        entry.text.endsWith("\\")
      ) {
        return entry.text;
      }
      return `${entry.text}  `;
    })
    .join("\n");
}

function buildSourceArticle(
  markdown: string,
  fallbackMarkdown: string,
  project: string,
): { markdown: string; built: ArticleOutput } {
  try {
    const built = buildArticle({
      project,
      path: ARTICLE_SRC,
      source: markdown,
      readFile: () => "",
      blobHash: () => undefined,
      frameHash: () => undefined,
      mermaid: new Map(),
    });
    if (!built.problems.some((problem) => problem.severity === "error")) {
      return { markdown, built };
    }
  } catch (error) {
    if (!(error instanceof MarkdownTooDeep)) throw error;
  }
  const built = buildArticle({
    project,
    path: ARTICLE_SRC,
    source: fallbackMarkdown,
    readFile: () => "",
    blobHash: () => undefined,
    frameHash: () => undefined,
    mermaid: new Map(),
  });
  return { markdown: fallbackMarkdown, built };
}

function normalizeSourceUrl(raw: string): { url: string; defaultTitle: string } {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > LINK_MAX_LENGTH || hasControlChars(trimmed)) {
    throw new ApiError("invalid", "Use a valid http or https link up to 2000 characters.");
  }
  const schemeMatch = /^https?:\/\/([^/?#]*)/i.exec(trimmed);
  if (!schemeMatch) {
    throw new ApiError("invalid", "Only http and https links are supported.");
  }
  if ((schemeMatch[1] ?? "").includes("@")) {
    throw new ApiError("invalid", "Links can't include a username or password.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ApiError("invalid", "Use a valid http or https link.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ApiError("invalid", "Only http and https links are supported.");
  }
  if (parsed.username || parsed.password || !parsed.hostname) {
    throw new ApiError("invalid", "Links can't include a username or password.");
  }
  parsed.hash = "";
  const url = parsed.toString();
  if (url.length > LINK_MAX_LENGTH || !/^https?:\/\/\S+$/.test(url)) {
    throw new ApiError("invalid", "Use a valid http or https link up to 2000 characters.");
  }
  const pathname = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
  const defaultTitle = singleLine(`${parsed.host}${pathname}`) || parsed.host;
  return { url, defaultTitle };
}

function firstLineTitle(text: string): string {
  for (const raw of text.replace(/\r\n?|\n/g, "\n").split("\n")) {
    const cleaned = singleLine(raw.replace(/^#+\s*/, ""));
    if (cleaned) return cleaned;
  }
  return "Source";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

const isReservedWikiSlug = (slug: string) => RESERVED_SLUGS.has(slug) || slug === WIKI_RULES_SLUG;

function generatedSlug(id: string) {
  return `source-${id.replace(/-/g, "").toLowerCase()}`;
}

function slugCandidates(explicitTitle: string | null, id: string): string[] {
  const auto = generatedSlug(id);
  if (!explicitTitle) return [auto];
  const base = wikiSlug(explicitTitle);
  if (!base) return [auto];
  const short = id.replace(/-/g, "").toLowerCase().slice(0, 8);
  const disambiguated = `${base.slice(0, 40 - 1 - short.length).replace(/-+$/, "")}-${short}`;
  if (isReservedWikiSlug(base)) return [disambiguated, auto];
  return [base, disambiguated, auto];
}

function fallbackJob(delivery: { id: string; createdAt: Date }, personName: string): AgentJob {
  return {
    id: delivery.id,
    kind: "source",
    state: "waiting",
    machine: null,
    link: null,
    goal: null,
    run: null,
    by: personName,
    mine: true,
    at: delivery.createdAt.toISOString(),
    error: null,
  };
}

async function parseMultipart(request: Request): Promise<{ input: AddSource; file: File | null }> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw new ApiError("invalid", "Send this as multipart/form-data.");
  }
  const bytes = await readLimited(request, MULTIPART_MAX_BYTES);
  const parseForm = async () => {
    try {
      return await new Response(bytes, { headers: { "Content-Type": contentType } }).formData();
    } catch {
      throw new ApiError("invalid", "That upload isn't valid multipart form data.");
    }
  };
  const form = await parseForm();
  const sourceParts = form.getAll("source");
  if (sourceParts.length !== 1 || typeof sourceParts[0] !== "string") {
    throw new ApiError("invalid", "Send a single JSON source field.");
  }
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(sourceParts[0]);
  } catch {
    throw new ApiError("invalid", "The source field must be JSON.");
  }
  const parsed = AddSource.safeParse(rawJson);
  if (!parsed.success) {
    throw new ApiError("invalid", "The source isn't valid.", { issues: parsed.error.issues });
  }
  const fileParts = form.getAll("file");
  if (fileParts.length > 1) {
    throw new ApiError("invalid", "Send at most one file.");
  }
  const rawFile = fileParts[0];
  let file: File | null = null;
  if (rawFile !== undefined) {
    if (!(rawFile instanceof File)) {
      throw new ApiError("invalid", "The file field must be a file.");
    }
    file = rawFile;
  }
  return { input: parsed.data, file };
}

type PreparedSource = {
  title: string;
  explicitTitle: string | null;
  wikiMeta: WikiMeta;
  agentMaintained: boolean;
  markdown: string;
  built: ArticleOutput;
  cleanHtml: string;
  original: { path: string; bytes: Uint8Array } | null;
};

async function prepareSource(
  input: AddSource,
  file: File | null,
  projectSlug: string,
): Promise<PreparedSource> {
  if (input.title && hasNul(input.title)) throw new ApiError("invalid", "The title isn't valid.");
  if (input.note && hasNul(input.note)) throw new ApiError("invalid", "The note isn't valid.");
  const explicitTitle = input.title ? singleLine(input.title) || null : null;
  const note = input.note && input.note.length > 0 ? input.note : null;
  const noteBlock = note ? escapeBlockquote(note) : null;

  if (input.kind === "link") {
    if (file) throw new ApiError("invalid", "Only file sources take a file.");
    if (input.text !== undefined) throw new ApiError("invalid", "A link source doesn't take text.");
    if (!input.url) throw new ApiError("invalid", "Enter a link.");
    const { url, defaultTitle } = normalizeSourceUrl(input.url);
    const title = explicitTitle ?? defaultTitle;
    const linkLine = `[${escapeMarkdown(url)}](<${url}>)`;
    const markdown = [linkLine, noteBlock].filter(Boolean).join("\n\n");
    const { markdown: finalMd, built } = buildSourceArticle(markdown, markdown, projectSlug);
    return {
      title,
      explicitTitle,
      wikiMeta: { role: "source", sources: [], origin: url, untrusted: true },
      agentMaintained: true,
      markdown: finalMd,
      built,
      cleanHtml: sanitizeArticle(built.html),
      original: null,
    };
  }

  if (input.kind === "text") {
    if (file) throw new ApiError("invalid", "Only file sources take a file.");
    if (input.url !== undefined && input.url !== "") {
      throw new ApiError("invalid", "A text source doesn't take a link.");
    }
    if (input.text === undefined || input.text.trim().length === 0) {
      throw new ApiError("invalid", "Enter some text.");
    }
    if (hasNul(input.text)) throw new ApiError("invalid", "Text sources can't contain null bytes.");
    const rawBytes = encode(input.text);
    if (rawBytes.byteLength > SOURCE_TEXT_MAX) {
      throw new ApiError("too_large", "That text is too big.", { limit: SOURCE_TEXT_MAX });
    }
    const title = explicitTitle ?? firstLineTitle(input.text);
    const primary = [noteBlock, prepareSourceMarkdown(input.text)].filter(Boolean).join("\n\n");
    const fallback = [noteBlock, plainParagraphs(input.text)].filter(Boolean).join("\n\n");
    const { markdown: finalMd, built } = buildSourceArticle(primary, fallback, projectSlug);
    return {
      title,
      explicitTitle,
      wikiMeta: { role: "source", sources: [], untrusted: Boolean(input.outside) },
      agentMaintained: false,
      markdown: finalMd,
      built,
      cleanHtml: sanitizeArticle(built.html),
      original: { path: `${SOURCE_PREFIX}${TEXT_ORIGINAL_NAME}`, bytes: rawBytes },
    };
  }

  // kind === "file"
  if (!file) throw new ApiError("invalid", "Choose a file to upload.");
  if (input.url !== undefined && input.url !== "") {
    throw new ApiError("invalid", "A file source doesn't take a link.");
  }
  if (input.text !== undefined) {
    throw new ApiError("invalid", "A file source doesn't take text.");
  }
  const { name, ext } = safeOriginalFilename(file.name);
  const rawBytes = new Uint8Array(await file.arrayBuffer());
  if (rawBytes.byteLength === 0) {
    throw new ApiError("invalid", "That file is empty.");
  }
  const isText = isTextSourceExtension(ext);
  const limit = isText ? SOURCE_TEXT_MAX : SOURCE_FILE_MAX;
  if (rawBytes.byteLength > limit) {
    throw new ApiError("too_large", "That file is too big.", { limit });
  }
  // The download path is portable ASCII. Keep the uploaded filename on the page.
  const displayName = singleLine(file.name.split(/[/\\]/).at(-1) ?? "") || name;
  const title = explicitTitle ?? displayName;

  if (isText) {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
    } catch {
      throw new ApiError("invalid", "Text files must be valid UTF-8.");
    }
    if (hasNul(text)) {
      throw new ApiError("invalid", "Text files can't contain null bytes.");
    }
    if (text.trim().length === 0) {
      throw new ApiError("invalid", "That file is empty.");
    }
    const primary = [noteBlock, prepareSourceMarkdown(text)].filter(Boolean).join("\n\n");
    const fallback = [noteBlock, plainParagraphs(text)].filter(Boolean).join("\n\n");
    const { markdown: finalMd, built } = buildSourceArticle(primary, fallback, projectSlug);
    return {
      title,
      explicitTitle,
      wikiMeta: { role: "source", sources: [], untrusted: Boolean(input.outside) },
      agentMaintained: false,
      markdown: finalMd,
      built,
      cleanHtml: sanitizeArticle(built.html),
      original: { path: `${SOURCE_PREFIX}${name}`, bytes: rawBytes },
    };
  }

  // .pdf or .html: never parsed by the server; agent writes the summary on the page.
  const summaryLine = `**${escapeMarkdown(displayName)}** (${formatBytes(rawBytes.byteLength)})`;
  const markdown = [summaryLine, noteBlock].filter(Boolean).join("\n\n");
  const { markdown: finalMd, built } = buildSourceArticle(markdown, markdown, projectSlug);
  return {
    title,
    explicitTitle,
    wikiMeta: { role: "source", sources: [], untrusted: Boolean(input.outside) },
    agentMaintained: true,
    markdown: finalMd,
    built,
    cleanHtml: sanitizeArticle(built.html),
    original: { path: `${SOURCE_PREFIX}${name}`, bytes: rawBytes },
  };
}

function makeManifest(project: string, slug: string, title: string, wikiMeta: WikiMeta): Uint8Array {
  return encode(
    JSON.stringify(
      {
        project,
        slug,
        title,
        type: "docs",
        wiki: wikiMeta,
        pages: [{ id: ARTICLE_PAGE, kind: "article", src: ARTICLE_SRC, title }],
      },
      null,
      2,
    ),
  );
}

/**
 * `POST /api/wikis/:slug/sources` (17, "Sources"): creates the source page immediately and queues its
 * filing job in the same transaction. Retrying the same id from the same person for the same wiki returns
 * the existing page with 200; anything else reusing that id gets 409 conflict without details.
 */
export async function addSource(
  deps: Deps,
  org: OrgRow,
  caller: Caller,
  place: LoadedProject,
  request: Request,
): Promise<{ created: boolean; body: SourceAdded }> {
  if (caller.kind !== "person") {
    throw new ApiError("forbidden", "Only a signed-in browser can add a source.");
  }
  if (place.row.kind !== "wiki") {
    throw new ApiError("not_found", notWiki(place.row.slug));
  }
  if (request.headers.get("x-artifacts-request") !== "1") {
    throw new ApiError("csrf", "This request needs the X-Artifacts-Request header.");
  }

  const { input, file } = await parseMultipart(request);
  const prepared = await prepareSource(input, file, place.row.slug);

  // Stage content-addressed blobs outside the DB transaction so S3 I/O never holds a connection.
  const mdBytes = encode(prepared.markdown);
  const htmlBytes = encode(prepared.cleanHtml);
  const candidates = slugCandidates(prepared.explicitTitle, input.id);
  const initialSlug = candidates[0] as string;
  const initialManifestBytes = makeManifest(place.row.slug, initialSlug, prepared.title, prepared.wikiMeta);

  const stageSpecs: {
    key: "md" | "html" | "manifest" | "original";
    path: string;
    bytes: Uint8Array;
    type: string;
  }[] = [
    { key: "md", path: ARTICLE_SRC, bytes: mdBytes, type: "text/markdown" },
    { key: "html", path: articleHtmlPath(ARTICLE_PAGE), bytes: htmlBytes, type: "text/html; charset=utf-8" },
    { key: "manifest", path: MANIFEST, bytes: initialManifestBytes, type: "application/json" },
    ...(prepared.original
      ? [
          {
            key: "original" as const,
            path: prepared.original.path,
            bytes: prepared.original.bytes,
            type: ORIGINAL_CONTENT_TYPE,
          },
        ]
      : []),
  ];

  // Skip staging S3 blobs when a sequential retry already has a committed delivery.
  const [seen] = await deps.db
    .select({ id: deliveries.id })
    .from(deliveries)
    .where(eq(deliveries.id, input.id))
    .limit(1);

  const stagedHashes = new Map<string, string>();
  if (!seen) {
    await Promise.all(
      stageSpecs.map(async (spec) => {
        stagedHashes.set(spec.key, await putBlob(deps, org.id, spec.bytes, spec.type));
      }),
    );
  }

  const themeParsed = ArticleTheme.safeParse(org.brand?.theme ?? {});
  const theme = themeParsed.success && Object.keys(themeParsed.data).length > 0 ? themeParsed.data : null;

  const outcome = await deps.db.transaction(async (tx) => {
    // Serialize concurrent requests sharing the same client id before touching artifacts or jobs.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.id}, ${SOURCE_ID_LOCK}))`);

    const [existingDelivery] = await tx
      .select({
        id: deliveries.id,
        orgId: deliveries.orgId,
        kind: deliveries.kind,
        requestedBy: deliveries.requestedBy,
        artifactId: deliveries.artifactId,
        createdAt: deliveries.createdAt,
      })
      .from(deliveries)
      .where(eq(deliveries.id, input.id))
      .limit(1);

    if (existingDelivery) {
      if (
        existingDelivery.orgId !== org.id ||
        existingDelivery.kind !== "source" ||
        existingDelivery.requestedBy !== caller.person.id
      ) {
        throw new ApiError("conflict", "That source id is already in use.");
      }
      const [existingArtifact] = await tx
        .select()
        .from(artifacts)
        .where(and(eq(artifacts.id, existingDelivery.artifactId), eq(artifacts.orgId, org.id)))
        .limit(1);
      if (!existingArtifact || existingArtifact.projectId !== place.id) {
        throw new ApiError("conflict", "That source id is already in use.");
      }
      return { created: false as const, artifact: existingArtifact, delivery: existingDelivery };
    }

    const [projectRow] = await tx
      .select()
      .from(projects)
      .where(and(eq(projects.id, place.id), eq(projects.orgId, org.id)))
      .limit(1);
    if (projectRow?.kind !== "wiki") {
      throw new ApiError("not_found", notWiki(place.row.slug));
    }
    const freshPlace = await toProject(inTx(deps, tx), projectRow);
    if (!can(caller, "project.publish", freshPlace)) {
      throw new ApiError("forbidden", "You can't add to that project.");
    }

    const now = deps.clock.now();
    const artifactId = Bun.randomUUIDv7();
    await lockArtifact(tx, artifactId, "content");
    await lockArtifact(tx, artifactId, "threads");
    await lockBlobs(tx, "shared");

    let made: typeof artifacts.$inferSelect | undefined;
    let chosenSlug = initialSlug;
    for (const candidate of candidates) {
      const [row] = await tx
        .insert(artifacts)
        .values({
          id: artifactId,
          orgId: org.id,
          projectId: place.id,
          slug: candidate,
          title: prepared.title,
          visibility: org.settings.defaultVisibility,
          publisherId: caller.person.id,
          agentMaintained: prepared.agentMaintained,
          agentMaintainedBy: prepared.agentMaintained ? caller.person.id : null,
          agentMaintainedAt: prepared.agentMaintained ? now : null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: [artifacts.projectId, artifacts.slug] })
        .returning();
      if (row) {
        made = row;
        chosenSlug = candidate;
        break;
      }
    }
    if (!made) {
      throw new ApiError("conflict", "That slug is taken.");
    }

    // Re-build manifest if a slug collision picked a fallback slug; ensure every blob row is present.
    const manifestBytes =
      chosenSlug === initialSlug
        ? initialManifestBytes
        : makeManifest(place.row.slug, chosenSlug, prepared.title, prepared.wikiMeta);
    const activeSpecs = stageSpecs.map((spec) =>
      spec.key === "manifest" ? { ...spec, bytes: manifestBytes } : spec,
    );
    if (chosenSlug !== initialSlug) stagedHashes.delete("manifest");

    const candidateHashes = activeSpecs
      .map((spec) => stagedHashes.get(spec.key))
      .filter((hash): hash is string => Boolean(hash));
    const presentSet = new Set(
      candidateHashes.length
        ? (
            await tx
              .select({ hash: blobs.hash })
              .from(blobs)
              .where(and(eq(blobs.orgId, org.id), inArray(blobs.hash, candidateHashes)))
          ).map((row) => row.hash)
        : [],
    );
    const missing = activeSpecs.filter((spec) => {
      const hash = stagedHashes.get(spec.key);
      return !hash || !presentSet.has(hash);
    });
    if (missing.length > 0) {
      const written = await putBlobsIn(
        deps,
        tx,
        org.id,
        missing.map(({ bytes, type }) => ({ body: bytes, type })),
      );
      missing.forEach((spec, index) => {
        stagedHashes.set(spec.key, written[index] as string);
      });
    }

    const files: VersionFiles = {};
    for (const spec of activeSpecs) {
      files[spec.path] = {
        hash: stagedHashes.get(spec.key) as string,
        size: spec.bytes.byteLength,
        type: spec.type,
      };
    }

    const htmlHash = stagedHashes.get("html") as string;
    const article = articleRecords(prepared.built, {
      id: ARTICLE_PAGE,
      title: prepared.title,
      group: null,
      position: 0,
      htmlHash,
      theme,
    });
    const links = articleLinks(prepared.cleanHtml).filter(
      (link) => link !== `${place.row.slug}/${chosenSlug}`,
    );

    await commitVersion(
      tx,
      undefined,
      {
        artifactId,
        type: "docs",
        orgId: org.id,
        projectId: place.id,
        title: prepared.title,
        files,
        backendHash: null,
        message: null,
        name: null,
        notes: {},
        summary: null,
        tags: null,
        wiki: prepared.wikiMeta,
        links,
        pages: [article.page],
        frames: [],
        blocks: article.blocks,
        checkpoint: null,
        docSeq: null,
        now,
      },
      { personId: caller.person.id, agent: null },
    );

    const createdArtifact = { ...made, latestVersion: 1, type: "docs" as const };
    const loaded = await toResource(inTx(deps, tx), createdArtifact);
    const delivery = await queueJob(tx, {
      id: input.id,
      kind: "source",
      sourceTitle: prepared.explicitTitle,
      artifact: loaded,
      personId: caller.person.id,
      now,
    });

    return { created: true as const, artifact: createdArtifact, delivery };
  });

  if (outcome.created) {
    void deps.events.emit(outcome.artifact.id, "version", { version: 1 });
    await dispatchNow(deps, org.id);
  }

  const job =
    (await jobsOn(deps, caller, "source", [outcome.artifact.id])).get(outcome.artifact.id) ??
    fallbackJob(outcome.delivery, caller.person.name);

  return {
    created: outcome.created,
    body: {
      id: outcome.artifact.id,
      project: place.row.slug,
      slug: outcome.artifact.slug,
      title: outcome.artifact.title,
      url: `${deps.env.publicUrl}/${place.row.slug}/${outcome.artifact.slug}`,
      job,
    },
  };
}
