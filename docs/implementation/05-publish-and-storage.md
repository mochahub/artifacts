# 05 · Publishing, rendering and storage

**Contract document** for the manifest schema, the render outputs, re-anchoring and clean-up. Endpoints are in [03-api.md](03-api.md#publishing-cli); tables and bucket prefixes in [02-data-model.md](02-data-model.md).

## The manifest (`artifact.json`)

Defined with zod in `packages/schema/src/manifest.ts`; `artifacts lint` reports schema errors with paths.

```ts
const Manifest = z.object({
  project: Slug,                 // a-z0-9-, 1–40, not reserved (06-viewer.md#routes)
  projectName: z.string().optional(),
  slug: Slug,
  title: z.string().min(1).max(120),
  summary: z.string().trim().min(1).max(280).optional(),     // required by lint: manifest/summary (07)
  tags: z.array(z.string().trim().min(1).max(32)).max(8).optional(),
  visibility: z.enum(["me", "org"]).optional(),
  theme: Theme.optional(),
  templateTheme: Theme.optional(),                           // a template's own look; everything else wins over it
  backend: z.object({ src: RelPath }).optional(),            // Phase 2
  pages: z.array(Page).min(1),
});
const Page = z.discriminatedUnion("kind", [
  z.object({ id: Key, kind: z.literal("article"), src: RelPath, title: z.string().optional(), group: z.string().optional() }),
  z.object({ id: Key, kind: z.literal("canvas"), title: z.string().optional(), group: z.string().optional(),
    boards: z.array(z.object({ id: Key, title: z.string(), subtitle: z.string().optional(), src: RelPath })).min(1),
    styles: z.array(RelPath).default([]), scripts: z.array(RelPath).default([]) }),
  z.object({ id: Key, kind: z.literal("prototype"), src: RelPath, device: Device.default("iphone") }),   // Phase 2
  z.object({ id: Key, kind: z.literal("gallery"), title: z.string().optional(), items: z.array(z.object({ src: RelPath, caption: z.string().optional() })) }), // Phase 2
]);
const Theme = z.object({
  accent: Hex.optional(), font: FontName.optional(), display: FontName.optional(),
  mode: z.enum(["light", "dark", "auto"]).optional(),        // leaving it out means auto
  radius: z.number().min(0).max(32).optional(), scale: z.number().min(0.85).max(1.25).optional(),
  neutrals: Neutrals.optional(), neutralsDark: Neutrals.optional(),   // { bg, card, text, muted, line }, each Hex, no other keys
});
// FontName: letters, digits, spaces and -, up to 40. Hex: #rrggbb.
// Key: a-z0-9-, 1–60. RelPath: relative, no "..", no leading "/", must exist.
```

**Fixtures** (SPEC §7.9) live next to the manifest: `fixtures/data.json` (`{ "shared": { key: value }, "me": { key: value } }`) and `fixtures/files/{shared,me}/<name>`.

**Theme.** `render` merges `templateTheme`, then the org's brand, then `theme`, into tokens (`themeCss` in `packages/schema/src/theme-css.ts`). On a canvas they're the last stylesheet in each board and live frame, so every template and any CSS using `var(--art-…)` follows them. On an article, `accent`, `font`, `display` and `radius` go in `pages.meta.theme`, which `commit` validates with the same rules, and the viewer sets them as custom properties on the article body only. Prototypes are the author's own page and aren't themed.

**Brand.** The CLI fetches `GET /api/brand` at each render, waiting at most 3 seconds, and caches it, so a render works offline; a stale copy prints a warning. Brand fonts are files in the bundle at `.artifacts/brand-fonts/<hash>.<format>`, with `@font-face` rules beside the tokens, because lint bans external fonts. They reach canvases and live frames. The viewer loads no publisher's fonts, so an article body names the family and falls back to a system font.

**`summary` and `tags` are the artifact's frontmatter:** what an agent reads instead of the whole document, so they're stored per version and capped in `packages/schema`. A version from before they existed stays valid, and shows a truncated first block instead (03).

## What gets uploaded

The bundle is:
- every file the manifest references
- everything those files reference by relative URL: `src`, `href`, CSS `url()`, `@import`, and JS `import` and `fetch` of literal relative paths
- the backend's source, with its relative imports
- `fixtures/data.json` and everything in `fixtures/files/`
- `artifact.json`, as written
- the generated outputs below

The first four are what `artifacts pull` gives back. Files nothing references aren't uploaded, so they aren't restored either.

The generated outputs have fixed names, in `packages/schema/src/bundle.ts`: `__og.webp` and `__backend.js` at the root, `__articles/<page>.html`, `__renders/<hash>.webp`, and `__board-<id>.html` and `__live-<frame>.html` beside a board's file. Only those count as generated. `artifacts pull` leaves them out, and so does a manifest rebuilt for an old version, so an author's own file whose name starts with `__` is kept.

Files are collected by a crawler that parses HTML (htmlparser2), CSS (postcss) and JS (es-module-lexer). Anything unreferenced isn't uploaded. Absolute URLs and paths outside the manifest's folder are lint errors.

| Output | Made by | Stored as |
|---|---|---|
| Source files (HTML, CSS, JS, images, fonts) | The author | `blobs/<sha256>`, with the path in `versions.files` |
| Images | `render` resizes over-budget images and converts them to WebP (AVIF where smaller) with sharp; the original path is kept and the content replaced | Blobs |
| Frame renders | Playwright WebKit (below) | `frames.renders` → blobs |
| Page cover renders | Playwright WebKit for prototypes, Sharp for article images | `pages.meta.cover` → blobs |
| Article HTML | The Markdown pipeline (below) | A blob; `pages.meta.htmlHash` |
| Backend module (Phase 2) | `bun build api/index.ts --no-macros --target=browser --format=esm --minify`, run from the CLI's helper folder (07) so the artifact's own Bun settings don't apply. A build that takes in a file from outside the artifact is refused | A blob; `versions.backend_hash` |

## Rendering canvases (CLI, Playwright WebKit)

For each canvas page and each board:
1. **Build the board page.** Start from a minimal HTML shell, add the page's `styles` and `scripts`, then the board's HTML. A local static server rooted at the bundle (`http://127.0.0.1:<port>/`) serves it beside the board's own file, as `__board-<id>.html`, so the board's relative paths work. All other network requests are blocked (`page.route("**", …)`; WebSockets by `routeWebSocket`, and a `connect-src 'self'` policy on the board page that its workers inherit) and reported, so a missing file fails here rather than in the viewer.
2. **Make it deterministic:**
   - inject the fixtures in place of the data API (`window.__ARTIFACTS_FIXTURES__`)
   - freeze `Date` to `2026-01-01T09:41:00` local
   - seed `Math.random` from the board id
   - disable animations (`prefers-reduced-motion`, and a stylesheet that zeroes durations)
   - wait for `document.fonts.ready` and every image's `decode()`
3. **Capture frames.** For every element with `data-frame`, record its id, `data-device`, title (`data-title`, or the nearest heading) and its box on the board. Screenshot the element at device scale factors 1, 2 and 3 (one browser context per factor), plus a thumbnail (1x, max 320 px wide).
4. **Encode and hash.** Encode each image as WebP with sharp (quality 82, effort 4). `content_hash` is the SHA-256 of the 1x **raw RGBA pixels** (decoded from the PNG Playwright returns), not of any encoded file, so encoder differences can't change it.
5. **Check determinism.** For `lint`, the 1x render is taken twice in fresh contexts; differing pixels are a lint error (§9 of the spec).
6. **Live frames.** If `data-live` is set on a frame, or the page kind is `prototype`, record `live_path`. For canvas frames, `render` writes a standalone `__live-<frame>.html` beside the board's file, so its relative paths work (the content host's CSP forbids `<base>`). It loads the page's styles and scripts and just that frame, and is added to the bundle.

The **contact sheet** `.artifacts/contact-sheet.png` tiles every 1x render with its id, for the agent to look at before publishing (the skill requires it).

**OG image:** a 1200×630 composite of the first three frames (or the article title set in the kit's article type), as `__og.webp` in the bundle.

## Card covers

`publish` and `pack` capture one desktop WebKit viewport (1280 × 800 at 1x) per prototype. The CLI uploads each WebP like a frame render and stores its hash and dimensions in the page's optional `meta.cover`. A capture that fails leaves that page without a picture and produces a warning. The CLI can refresh a cover from the published bundle using `artifacts cover refresh` (07).

For an article, the server reads the first bundled image reference from its sanitized HTML. It resizes the image to fit within 640 × 640 without upscaling and writes a content-addressed WebP. A cover can use only an image file or frame render referenced by that version. A background job also fills missing metadata on existing latest versions and on editor checkpoints. It records `cover: null` for pages without a usable image. Card queries read the stored metadata in a batch. Cover blobs use the same download authorization and garbage collection as frame renders.

## Building articles (CLI)

The pipeline is in `packages/schema/src/article.ts`, which the CLI uses and the server uses for `artifacts_publish_article` (03). Pipeline: unified, then `remark-parse`, `remark-gfm` and `remark-directive`. Markdown whose quotes, lists or `:::` directives nest more than 32 deep is refused before it is parsed, so parse time stays about linear in size; editing ops are refused the same way. Custom plugins handle:
- **callouts:** `> [!NOTE]`
- **figures:** an image followed by an italic paragraph becomes `figure` with `figcaption`
- **verdict badges:** `{Verified}`, `{Unverified}`
- **components:** `:::stats`, `:::compare` and `:::steps` containers around ordinary lists and tables become `data-component`, from a closed list the allowlist enforces
- **`::frame{ref="mocks/onboarding/welcome"}`:** resolves to the frame's render hash in this version
- **`::chart{src="charts/x.json"}`:** `{ "type": "bar"|"line", "labels": [...], "series": [{ "name", "values": [...] }] }` drawn to SVG by the CLI at publish
- **Mermaid code blocks:** rendered to SVG in WebKit at publish

It then runs `remark-rehype`, `rehype-slug` and `rehype-sanitize`. Sanitizing uses an allowlist (no `script`, `style`, `iframe`, event attributes or `javascript:` URLs); **raw HTML in Markdown is dropped**.

**Block ids:**
- Each heading gets its slug.
- Each other top-level block (paragraph, list, table, figure, callout, code) gets `<heading slug>/p<n>`, counting from 1 under its heading (`intro/p<n>` before the first heading).
- Each block's `data-block` attribute is its id.
- Each block's `content_hash` is the SHA-256 of its normalized text (whitespace collapsed).
- `blocks.text` stores the plain text.
- **Editable wiki pages are the exception** ([13](13-editing.md#block-ids)): once a page is edited, its blocks keep lasting ids like `~k3j9x0a1b2`, carried in `pages.meta.blockIds` and passed to `buildArticle` as `blockIds`. Headings keep their slug as `id` and in the outline. A later CLI publish to such a page keeps ids by matching content.

**The server re-sanitizes at commit.** The CLI's output can't be trusted (any token with `publish` could upload anything), and article HTML is inserted into the viewer's own page. So `commit` re-runs `rehype-sanitize` with the same allowlist (`@artifacts/schema/sanitize`) over every article's HTML blob, including inline SVG from Mermaid and charts (no `script`, `foreignObject`, `math`, `style` elements or attributes, or event attributes; reading the output again adds no element or attribute that wasn't checked). Mermaid's styles are copied onto presentation attributes in the render helper, because a `<style>` in an article would apply to the whole viewer page. It stores the result as a new blob and records that hash in `pages.meta.htmlHash`. The viewer only ever loads that hash.

Images referenced by articles are bundle files; the viewer loads them through `GET /api/artifacts/:id/r/:hash`. The CLI rewrites `src` to `artifacts:blob/<hash>` and the viewer maps that. The allowlist accepts no other `img` `src`: a relative, protocol-relative or absolute address is dropped, because it would load from the viewer's own origin or tell a third party who is reading. In inline SVG, `fill` and `stroke` take a colour or a `url(#id)` reference inside the same SVG, and nothing else.

## Publish protocol (CLI side)

1. **Gate.** Run `lint`, which renders, and stop on errors.
2. **Hash.** SHA-256 every bundle file and render.
3. **Prepare.** `POST /api/publish/prepare` with all `{ path, sha256, size, type }`. The response lists only missing hashes, each with a presigned PUT.
4. **Upload.** Upload missing blobs with 6 parallel PUTs, sending `Content-Type` and `Cache-Control: public, max-age=31536000, immutable` as signed headers. Retry 3 times with backoff.
   Each PUT is signed with `If-None-Match: *`, so it can only create an object, never replace one. A 412 means the object already exists; the upload moves on, and commit decides whether its content is right.
5. **Commit.** `POST /api/publish/commit` with files, pages, frames, blocks, message, `--name`, `--note` and the detected agent. Under the artifact's lock, the server checks again that the artifact is still where the upload named it and that the caller may still publish to it. It re-anchors threads and returns the summary.
6. **Report.** Print the result (format in [07-cli-and-skill.md](07-cli-and-skill.md#publish)). With `--json`, print the `PublishResult` as is.

**Agent detection:** `CLAUDECODE=1` means "Claude Code"; `CODEX_*` environment variables mean "Codex". `ARTIFACTS_AGENT` overrides it. Otherwise it's null, and the server records `agent` for any token (04).

## Re-anchoring

The server runs this inside commit, for every thread with `status ≠ resolved` and an anchor on a page that exists in the new version:

**Canvas** (`anchor.type = frame`):
- frame key missing in the new version: `anchor_state = orphaned`, page-level from now on, with a link to view it in `created_version`
- content hash differs from the frame's hash in `created_version`: `updated` ("frame changed since this comment")
- otherwise: `ok`

**Article text** (`anchor.type = text`):
1. If the block exists and contains `quote.exact` exactly once, it's `ok` (or `updated` if the block's hash changed).
2. Else search all blocks of the page for `exact`, scoring matches by how much `prefix` and `suffix` match nearby text. Use the best match above a threshold of 0.6 (normalized), and **move** the anchor's `blockKey`, marking it `updated`.
3. Else `orphaned`.

**Article block** (`anchor.type = block`): treated like a canvas frame, keyed by `blockKey`.

**Comments on an older version.** Someone still reading v1 can comment on it after v2 is out. That thread alone is checked against the latest version, by the same rules, in the transaction that makes it. The transaction takes the artifact's `content` lock, then `threads`, so a publish at the same moment comes either before or after it.

**Restored and removed versions:**
- Restoring a version re-anchors exactly the same way.
- Removing a version moves threads made on it to the next live version, with the removed version added to `moved_from_versions` and their anchors re-checked against that version. The API reports `anchorState: moved_version` for them while the anchor is still fine. Purging any version a thread moved off deletes its crop and removes quoted text, because both may show what was removed, even when the thread moved again later.

The change summary in `PublishResult` and `GET /compare` comes from comparing `content_hash` per frame key and block key between the two versions.

## Crops

When a canvas thread is created:
1. The server reads the frame's 2x render.
2. It cuts a 480×320 window centred on the pin (clamped to the frame), with sharp.
3. It draws the pin's position as a 6 px yellow ring.
4. It writes `crops/<thread id>.webp`.

The render is the author's upload, so sharp is given a limit of 64 million input pixels and only WebP, PNG and JPEG are accepted. A render over either gets no crop; the comment is saved anyway.

Article threads have no crop; their quote is the context.

## Presigned URLs

- **Library:** `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`, path-style, created with `requestChecksumCalculation: "WHEN_REQUIRED"` and `responseChecksumValidation: "WHEN_REQUIRED"`. The SDK's default puts a checksum of an empty body into presigned PUT URLs, which some S3 servers reject (spike S3).
- **Endpoint:** `S3_ENDPOINT` (Railway's bucket endpoint, or SeaweedFS's).
- **GET URLs:** signed with the time rounded down to the UTC day and an expiry of 24 hours plus a margin, so URLs are stable within a day (03).
- **PUT URLs:** signed per request, valid 15 minutes, with `Content-Type`, `Content-Length`, `Cache-Control` and `If-None-Match: *` signed.
- **Verifying content:** the `blobs` table (02) lists hashes the server has checked. `prepare` calls a hash missing unless it has a row. `commit` downloads every referenced hash without a row, hashes it, and adds the row. Reading from the bucket is free, and each blob is only read once. It's read in 8 MB pieces (`Bucket.open`), six files at a time, so a publish of big files holds tens of megabytes, not all of them.
  - **A row is a promise** that the object is there and holds those bytes. So a row is only written while holding the clean-up lock (below), after a `HEAD` shows the same ETag that was hashed.
  - **Bytes that don't match their hash** are deleted, so the file can be sent again, and the commit answers 400 `invalid`. The delete carries `If-Match` with the ETag just read, so it never takes bytes that replaced them. The bucket must honour `If-Match` on `DELETE`, as SeaweedFS and Railway's do.
  - **Bytes that match their hash are never deleted by a commit.** One that declares the wrong size for them gets 400 `invalid`, and the object stays for whoever else uses it.
  - **A file that clean-up took in the meantime** makes the commit a 409 `conflict`: publishing again uploads it.

## Clean-up

A job in the app (`apps/server/src/jobs/`) runs daily, guarded by `pg_try_advisory_xact_lock(<constant>)` so only one replica runs it. The first run is a minute after boot, so a server redeployed daily still reaches it. The jobs, each also available as `POST /internal/jobs/:name`, are:

1. **Purge expired deletions.** Artifacts with `purge_after < now()`, then removed versions with `purge_after < now()`. Artifact purge:
   - In one transaction, delete threads, comments, decisions, views, access, links, invites, versions, pages, frames, blocks and activity for the artifact.
   - Insert one `tombstones` row and one `purged` activity row.
   - Delete the `crops/<thread id>.webp` objects and every object under `data/<artifact id>/`.
2. **Collect garbage.**
   - **The clean-up lock** (`lockBlobs`, an advisory lock) keeps this apart from anyone counting on a stored file. Recording a blob and making a version (publish, checkpoint) hold it shared until they commit. Clean-up holds it exclusively, and no other lock, only while it checks and deletes one listed page of objects; a page with nothing to delete doesn't take it. Everyone who publishes or saves waits behind it, so it waits at most 3 seconds for the lock and holds it at most 15 seconds against the bucket: past either, this run stops and the next one takes it up.
   - **Rows first, then objects,** in two transactions, each checking again what is used. A crash between them leaves an object without a row, which the next day's run deletes, never a row without its object.
   - **Referenced set:** every hash in `versions.files`, `versions.backend_hash`, `frames.renders`, `pages.meta.htmlHash` and a gallery's `pages.meta.items` of non-purged versions, and every font in `org.brand` and in `brand_proposals`, which outlive the sample that brought them.
   - **Sweep:** list `blobs/` (paginated `ListObjectsV2`) and delete objects not in the set whose `LastModified` is more than 24 hours old. The age check protects uploads from a publish that hasn't committed yet, and is repeated on the object just before it's deleted, in case it was uploaded again.
   - **Orphans:** objects under `crops/` and `data/` whose thread or artifact row no longer exists, and are more than 24 hours old, are deleted too. That catches a purge whose bucket step failed after its rows were gone.
   - **Log:** record counts and bytes freed.
3. **Expire leftovers** (`expire`): `webauthn_challenges`, `device_codes`, ended `sessions` (with their push subscriptions), used or expired `invites` and `reset_links` older than 30 days, and `backend_logs` older than 24 hours.
4. **Recount usage** (`usage`): recounts `artifact_usage` for artifacts written in the last two days (08).
5. **Send the digest** (`digest`): one Web Push a day with a count of what happened, claimed through `org.last_digest_at` so a second replica or a restart doesn't send it twice. It runs after the others, outside the lock's transaction.

Steps 1 and 2 are named `purge` and `gc`.

A manual trigger exists for testing and operators: `POST /internal/jobs/:name` on the internal port, with `OPS_SECRET`.

## Native board checkpoints

[14 Boards](14-boards.md) defines immutable `__boards/<page>.json` checkpoint files and their canonical hashes. Checkpoints index native text for search and wiki links; draft and suggested text remain excluded. Browser captures attach only to their exact checkpoint hash and never create a content version. Checkpoint compaction purges deleted object maps while preserving retired identities. Board snapshots, validated assets and captures participate in blob garbage collection; expired capture tickets and staged uploads are swept. Republish preserves native objects and rendered-frame identities through the board merge.

Librarian imported sources use the DB-only `createArtifactLocked` primitive after staging and verifying original bytes, sanitized inert HTML and `__librarian_source.json` provenance outside the transaction. The source is archived at creation. Its provenance marker prevents unarchive and republish, preserving immutable originals. Failed or replay-only staging leaves unreferenced hashes for normal grace-period blob GC; shared hashes must not be eagerly deleted. Human-reviewed proposals use the same primitive with article/version/activity/proposal status/request receipt in one transaction (15).
