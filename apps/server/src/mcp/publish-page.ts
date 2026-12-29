import { isBundlePath, isGenerated, MANIFEST, PublishPrepare, Summary, Tags } from "@artifacts/schema";
import { z } from "zod";
import type { Asker } from "../auth/caller.ts";
import type { Deps } from "../deps.ts";
import { ApiError } from "../http/errors.ts";
import { putBlob } from "../publish/blobs.ts";
import type { Publisher } from "../publish/publisher.ts";

const MAX_ASSET_BYTES = 5 * 1024 * 1024;
const INDEX = "index.html";
const PAGE = "page";

const Input = PublishPrepare.pick({
  project: true,
  slug: true,
  title: true,
  type: true,
  origin: true,
}).extend({
  summary: Summary,
  html: z.string().min(1),
  files: z
    .array(z.object({ path: z.string(), base64: z.string(), contentType: z.string() }))
    .max(20)
    .default([]),
  tags: Tags.optional(),
  message: z.string().max(2000).optional(),
});

export async function publishPage(
  deps: Deps,
  publisher: Publisher,
  asker: Asker,
  input: unknown,
  agent: string,
) {
  const parsed = Input.safeParse(input);
  if (!parsed.success) {
    throw new ApiError(
      "invalid",
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n"),
    );
  }
  const { project, slug, title, type, origin, summary, tags, message, html, files } = parsed.data;
  const paths = new Set([MANIFEST, INDEX, "__librarian_source.json"]);
  let total = 0;
  const assets = files.map((file) => {
    const { path, base64, contentType } = file;
    if (!isBundlePath(path) || path.startsWith("__boards/") || isGenerated(path) || paths.has(path)) {
      throw new ApiError("invalid", `${path.slice(0, 200)} isn't an available path in the bundle.`);
    }
    paths.add(path);
    if (base64.length > 4 * Math.ceil((MAX_ASSET_BYTES - total) / 3)) {
      throw new ApiError("too_large", "The files exceed 5 MB.");
    }
    const bytes = Buffer.from(base64, "base64");
    if (bytes.toString("base64") !== base64) throw new ApiError("invalid", `${path} isn't valid base64.`);
    total += bytes.length;
    if (total > MAX_ASSET_BYTES) throw new ApiError("too_large", "The files exceed 5 MB.");
    return { path, bytes, type: contentType };
  });
  const page = { id: PAGE, kind: "prototype", src: INDEX, title };
  const manifest = JSON.stringify({ project, slug, title, type, summary, tags, pages: [page] }, null, 2);
  const bundle = [
    { path: INDEX, bytes: Buffer.from(html), type: "text/html; charset=utf-8" },
    { path: MANIFEST, bytes: Buffer.from(manifest), type: "application/json" },
    ...assets,
  ].map(({ path, bytes, type }) => ({
    bytes,
    entry: {
      path,
      sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
      size: bytes.length,
      type,
    },
  }));
  const prepared = await publisher.prepare(asker, {
    project,
    slug,
    title,
    type,
    origin,
    files: bundle.map(({ entry }) => entry),
  });
  await Promise.all(bundle.map(({ entry, bytes }) => putBlob(deps, asker.org.id, bytes, entry.type)));
  return publisher.commit(
    asker,
    {
      uploadId: prepared.uploadId,
      summary,
      tags,
      message,
      notes: {},
      agent,
      files: Object.fromEntries(
        bundle.map(({ entry }) => [entry.path, { hash: entry.sha256, size: entry.size, type: entry.type }]),
      ),
      pages: [{ key: PAGE, kind: "prototype", title, group: null, position: 0, meta: { livePath: INDEX } }],
      frames: [],
      blocks: [],
    },
    null,
    { singlePrototype: { pageKey: PAGE, generatedFiles: [INDEX, MANIFEST] } },
  );
}
