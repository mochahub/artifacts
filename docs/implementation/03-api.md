# 03 · HTTP API

**Contract document.** This file owns every path, request and response shape, header and error code. Types live in `packages/schema` (zod) and are generated from what's written here. Permissions are decided by one function ([04-auth-and-permissions.md](04-auth-and-permissions.md)); this file names the action each route checks.

## Servers and ports

The app is one process listening on three ports:

| Port (env) | Default | Reached from | Serves |
|---|---|---|---|
| `PORT` | 8080 | Public: every viewer domain (`PUBLIC_URL`, `MORE_URLS`, `org.home_domain`) | The viewer SPA, `/api/*`, `/.well-known/webauthn` |
| `CONTENT_PORT` | 8081 | Public: the content domain (`CONTENT_URL`) | `/t/<token>/…`, the **Live previews** host |
| `INTERNAL_PORT` | 8082 | Railway private network only; no domain is attached | `/internal/jobs/*`, for operators and tests |

Requests to the viewer port with a `Host` that isn't a viewer domain get 421, except `GET /api/health`, which answers any `Host` because Railway's and Docker's health checks send their own. Requests to the content port for anything but `/t/` get 404; `/t/` on another `Host` gets 421.

## Conventions

- **JSON** in and out, `Content-Type: application/json; charset=utf-8`. Times are ISO 8601 strings. Ids are UUIDs.
- **Callers** authenticate with one of these (details in 04):
  - the `art_session` cookie (people in the viewer)
  - `Authorization: Bearer art_…` (CLI and org tokens)
  - the `art_guest` cookie (share-link guests)
  - a path capability token (content host only)
- **CSRF:** every non-GET request on the viewer port that's authenticated by a cookie must carry an `Origin` header equal to one of the viewer origins; otherwise 403 `csrf`. A `POST` with a cookie can't have a content type an HTML form can send (`application/x-www-form-urlencoded`, `multipart/form-data`, `text/plain`): that is 403 `csrf` too. One with no body needs no content type.
- **Caching:** list and detail `GET`s return an `ETag`; clients send `If-None-Match` and get 304. The MVP viewer polls with this (every 10 seconds on an open artifact, 60 seconds elsewhere).
- **Compression:** the viewer's hashed files go out as `br` or `gzip` when the client accepts one, compressed once per process. JSON of 1 KB or more goes out as `gzip` on the routes whose guard says `compress`: the lists, search, activity, versions, and reading an artifact, a wiki or a board. Their `ETag` is weak then, and matches the same as the strong one. A route can say it only if its answer can hold no secret, such as a token or a signed address (threads, bundles, access, invites, uploads), because the size of a compressed answer can give one away beside text that somebody else wrote. Event streams, pictures, media and answers to a `Range` are never compressed, and an answer that is already encoded isn't encoded again.
- **Pagination:** cursor-based, `?limit=50&before=<cursor>`; responses have `nextCursor` (null at the end).
- **Request id:** every response carries `X-Request-Id`, the `requestId` in the logs.
- **Version header:** every response carries `Artifacts-Version: <server semver>`. The CLI sends `Artifacts-CLI: <semver>`; if it's below the server's minimum, the server answers 426 `cli_outdated` with `{ minVersion }`.

### Errors

```json
{ "error": { "code": "not_found", "message": "No artifact camerabuddy/roadmap.", "details": {} } }
```

| HTTP | `code` | When |
|---|---|---|
| 400 | `invalid` | Body fails validation; `details` has zod issues. Also a number or text Postgres refuses (a version past 2,147,483,647, a NUL byte), with empty `details`. |
| 401 | `unauthenticated` | No valid caller |
| 401 | `recent_auth_required` | The action needs a sign-in within 10 minutes; the viewer re-prompts |
| 403 | `forbidden` | Caller can't do this |
| 403 | `csrf` | Bad `Origin`, or a form's content type on a `POST` with a cookie |
| 403 | `read_only` | The artifact is archived (SPEC §5.5) |
| 404 | `not_found` | Missing, or not visible to the caller (never reveal existence) |
| 409 | `conflict` | Slug taken, version not latest, etc. |
| 409 | `slug_deleted` | Publishing to a slug in Recently deleted, for a caller who could see that artifact; `details: { deletedAt, deletedBy }`. Anyone else gets plain `conflict` |
| 410 | `gone` | Expired or used invite, reset or share link; a deleted artifact's page, only for a caller who could see it before it was deleted (everyone else gets 404, so a 410 never reveals that an artifact existed) |
| 412 | `precondition_failed` | `If-Match` didn't match (data store) |
| 413 | `too_large` | Over a size limit; `details: { limit }` |
| 421 | `misdirected` | Unknown `Host` |
| 426 | `cli_outdated` | CLI too old |
| 429 | `rate_limited` | `Retry-After` header set |
| 500 | `internal` | An unexpected failure; the detail is only in the logs |
| 503 | `setup_mode` | The deployment has no owner yet; only setup routes work |
| 503 | `busy` | A backend's queue is full |

## Setup and meta

| Method, path | Auth | Body → response |
|---|---|---|
| `GET /api/health` | none | `{ ok: true, version, setupMode: bool }` (Railway health check) |
| `GET /api/meta` | none | `{ version, minCliVersion, orgName, logoUrl?, homeDomain, publicUrl, contentUrl, viewerOrigins: [], google }`. `orgName` and `homeDomain` are null in setup mode; `contentUrl` is null until `CONTENT_URL` is set. `google` says whether Continue with Google shows. |
| `POST /api/setup` | `setupToken` in body | `{ setupToken, orgName, name, email, password, clientName, agent?, google?: { clientId, clientSecret } }` → `{ person, token }`. A Google client is stored, and stays off until an admin tests it. Only in setup mode; creates org (with `home_domain` = request `Host`), owner, password and a CLI token. 403 if the token is wrong (constant-time compare), 409 once set up. |
| `POST /api/recover` | `setupToken` in body | `{ setupToken, email }` → `{ resetUrl }` for an owner. Rate-limited to 5 per IP per hour. |
| `GET /.well-known/webauthn` | none | Only on the home domain: `{ "origins": [<other viewer origins>] }` (never the content origin). |

## Sign-in and account

| Method, path | Auth | Notes |
|---|---|---|
| `POST /api/auth/password` | none | `{ email, password }` → sets `art_session`; `{ person }`. Rate limits in 04. |
| `POST /api/auth/passkey/options` | none | `{ local?: bool }` → WebAuthn authentication options (`rpId`, `challengeId`). Empty `allowCredentials` (discoverable). `local` asks for this domain instead of the home domain, for browsers without Related Origin Requests. |
| `POST /api/auth/passkey/verify` | none | `{ challengeId, response }` → sets cookie; `{ person }` |
| `POST /api/auth/logout` | session or CLI token | Ends this session, or revokes the token that called it, so `artifacts logout` leaves nothing valid behind. |
| `GET /api/me` | any person caller | `{ person: { id, name, email, role, pictureUrl? }, org: { name }, recentAuth: bool }` |
| `GET /api/profile` | `profile.manage` | `{ name, email, pictureUrl? }`. Email is null for guests. |
| `PUT /api/profile/picture` | `profile.manage` | Raw image body. Updates the caller's own picture and returns `{ url }`. |
| `DELETE /api/profile/picture` | `profile.manage` | Removes the caller's picture and returns `{ url: null }`. |
| `GET /api/me/sessions` | session | Sessions, CLI tokens and connectors: `[{ id, kind: "session"\|"cli"\|"connector", name, userAgent, lastSeenAt, current }]` |
| `DELETE /api/me/sessions/:id` | session | Ends a session, revokes a CLI token, or ends a connector and every token from it. |
| `POST /api/me/password` | session, recent auth | `{ password }` (12+ chars) → ends other sessions. |
| `GET /api/me/passkeys` | session | `{ passkeys: [{ id, name, rpId, createdAt, lastUsedAt }], passwordSetAt }` |
| `POST /api/me/passkeys/options` | session, recent auth | → registration options for `rpId` = home domain (or the current domain when the client says it lacks Related Origin Requests). |
| `POST /api/me/passkeys/verify` | session, recent auth | `{ challengeId, response, name? }` → `{ passkey }` |
| `PATCH /api/me/passkeys/:id` | session | `{ name }` |
| `DELETE /api/me/passkeys/:id` | session, recent auth | Refused if it's the person's only credential. A linked Google account counts while Google is on. |
| `POST /api/auth/reauth` | session | `{ password }` or a passkey assertion → refreshes `auth_at`. |
| `POST /api/auth/reauth/check` | session, recent auth | `{ ok: true }`, or 401 `recent_auth_required`. It lets the viewer confirm someone before a redirect, which it can't retry. |
| `GET /api/auth/google/start?intent=&next=&invite=` | none | 302 to Google, with a cookie for this round trip. `intent` is `signin` (the default), `invite`, `link`, `reauth` or `test`; the last three need a session, and refuse a request from another site. 404 while Google is off, except `test`. A link, not a form, because of CSP `form-action 'self'`. Viewer origins only. 60 per IP per 15 minutes. |
| `GET /api/auth/google/callback?state=&code=` | none | Finishes it, then 302 to the viewer with `?google=<result>`: `expired`, `off`, `cancelled`, `failed`, `unverified`, `link-first`, `not-linked`, `no-account`, `invite-mismatch`, `invite-gone`, `in-use`, `recent`, `mismatch`, `linked`, `confirmed` or `tested`. The redirect URI is this path on each viewer origin. 60 per IP per 15 minutes. |
| `GET /api/me/identities` | session | `{ identities: [{ id, provider, email, lastUsedAt }], passkeys, password, google }`: what the person can confirm themselves with, for the re-auth sheet. |
| `DELETE /api/me/identities/:id` | session, recent auth | Refused if it's the person's only way in. |


### Invites, resets and joining

| Method, path | Auth | Notes |
|---|---|---|
| `GET /api/invites/:token` | none | Preview: `{ orgName, invitedBy, role, email, artifact?: { title }, project?: { name }, teams?: [name] }`; 410 if used or expired. |
| `POST /api/invites/:token/accept` | none | `{ name, password? }` → creates the person, sets `art_session`; the viewer then offers passkey registration. |
| `GET /api/reset/:token` | none | Preview: `{ email }` or 410. |
| `POST /api/reset/:token` | none | `{ password }` → sets it, ends the person's other sessions, deletes their linked Google account, revokes the unused invites and reset links they issued, denies a CLI sign-in they approved that hasn't been collected, signs in. |

### Device flow (CLI sign-in)

| Method, path | Auth | Notes |
|---|---|---|
| `POST /api/device/start` | none | `{ clientName, agent? }` → `{ deviceCode, userCode, verificationUrl: "<PUBLIC_URL>/device", interval: 5, expiresIn: 600 }` |
| `POST /api/device/poll` | none | `{ deviceCode }` → `{ status: "pending" }`, `{ status: "denied" }`, or `{ status: "approved", token, person }` (once; then `used`). Polling faster than `interval` → 429. |
| `GET /api/device/:userCode` | session | `{ clientName, agent, createdAt, ip, userAgent }` for the approval page. The CLI prints the code and the URL without the code; the person types the code on `/device`, which then shows the client name, agent, IP and time before "Approve". A link alone can't get someone to approve a stranger's sign-in in one tap. |
| `POST /api/device/:userCode/approve` | session, recent auth | Creates a `cli` token with the default scopes. |
| `POST /api/device/:userCode/deny` | session | |

### Guests (share links)

| Method, path | Auth | Notes |
|---|---|---|
| `GET /api/s/:token` | none | `{ artifact: { id, project, slug, title, cover }, permission, needsName: bool, sharedBy }`; 410 if revoked or expired. |
| `GET /api/s/:token/cover` | none | 302 to the cover render, for the landing page, before the guest has a session. |
| `POST /api/s/:token/guest` | none | `{ name }` (1–60 chars) → sets `art_guest` if absent, creates `guest_links` row; `{ guest: { id, name } }` |

## Organization and people (admins)

| Method, path | Action checked | Notes |
|---|---|---|
| `GET /api/org` | `org.read` | Name, settings, domains (read-only view of `PUBLIC_URL`, `MORE_URLS`, `CONTENT_URL`, home domain). |
| `PATCH /api/org` | `org.manage` | `{ name?, settings? }` |
| `GET /api/org/google` | `org.manage` | `{ clientId, hasSecret, enabled, tested, redirectUris, autoJoin }`. The secret is never returned. `tested` is about the admin asking. |
| `PUT /api/org/google` | `org.manage`, recent auth | `{ clientId, clientSecret? }`. Saving turns Google off and clears the test. 409 for someone with no password or passkey, here and on turning it off or removing it, because they'd lose their way in. |
| `PATCH /api/org/google` | `org.manage`, recent auth | `{ enabled?, autoJoin? }`. `enabled: true` is 409 until this admin has finished a test. `autoJoin` is `{ domain, role, teamIds }` or null: `role` is `member` or `reviewer`, and `gmail.com` and `googlemail.com` are refused. |
| `DELETE /api/org/google` | `org.manage`, recent auth | Removes the client. Linked accounts stay, unused. |
| `GET /api/people` | `people.read` | Members and pending invites: `{ people: [], invites: [] }`; `?kind=outside` lists outside people with what's shared with them. Each person lists `teams: [{ slug, name, role }]`, `projects: [{ slug, name, permission }]` and `google`, whether one is linked. |
| `GET /api/people/search?q=` | `people.search` | `{ people: [{ id, name, email, role }] }`, 20 at most, matching a name or an email, outside people included. Under 2 characters finds nothing. Members and up, in a browser only. 60 a minute per person. |
| `PATCH /api/people/:id` | `people.manage` | `{ role }`. Only an owner changes owners; there's always at least one owner. An admin or owner who becomes a member or reviewer also loses the invites and reset links they issued that are still unused, and the organization tokens they made. |
| `DELETE /api/people/:id` | `people.manage` | Sets `removed_at`, ends sessions and tokens, deletes their teams, project grants and linked Google account, and revokes what they created: unused invites and reset links, organization tokens, share links (04). |
| `POST /api/people/:id/reset-link` | `people.invite` | → `{ url, expiresAt }`. A token gets 403 for an admin, an owner, itself, or anyone who leads a team or manages a project. |
| `POST /api/invites` | `people.invite` | `{ email, role, teamIds? }` → `{ invite, url }`. `teamIds` are joined on accepting, and a team deleted meanwhile is skipped. A token gets 403 for an invite with teams. |
| `DELETE /api/invites/:id` | `people.manage` | Revoke. |
| `POST /api/invites/:id/link` | `people.invite` | → `{ url }`. Secrets are stored hashed, so this makes a new link and the old one stops; it's what "Copy" does on a pending invite. A token gets 403 unless the invite is for a member or reviewer, with no teams. |
| `GET /api/tokens` / `POST /api/tokens` / `DELETE /api/tokens/:id` | `tokens.manage` + recent auth to create | Org tokens: `{ name, scopes, projectIds?, expiresAt? }` → `{ id, token }`, shown once. |
| `GET /api/shares` | `org.manage` | Every outside share: `{ links, people, projects, teams }`, the last two being project grants and team memberships held by outside people. |

## Teams

| Method, path | Action | Notes |
|---|---|---|
| `GET /api/teams` | `team.read` | `{ teams: [{ id, slug, name, description, members, role }] }`. `members` is a count; `role` is the caller's: `lead`, `member` or null. |
| `POST /api/teams` | `team.manage` | `{ name, slug?, description? }` → `{ team }`. The slug comes from the name if it's left out. 409 if it's taken. |
| `GET /api/teams/:slug` | `team.read` | `{ team, members: [{ id, name, email, role, orgRole }], shared: [{ id, project, slug, title, level }], permissions: { manage, members } }`. `shared` holds only what the caller can see. `members` is empty for a token, because it's the people directory. |
| `PATCH /api/teams/:slug` | `team.manage` | `{ name?, slug?, description? }` |
| `DELETE /api/teams/:slug` | `team.manage` | Ends the team and everything it was given. |
| `PUT /api/teams/:slug/members/:personId` | `team.members` | `{ role? }`, `member` by default. Adds someone, or changes their role. 400 for making a reviewer or an outside person a lead. |
| `DELETE /api/teams/:slug/members/:personId` | `team.members` | |

## Projects, artifacts and lists

| Method, path | Action | Notes |
|---|---|---|
| `GET /api/home` | `home.read` | `{ waiting: [ArtifactCard], recent: [ArtifactCard], frontPage: [ArtifactCard] }`: everything that waits for the caller, the last 20 they opened (their own works in progress first), and the 20 published last. |
| `GET /api/projects?q=&sort=recent\|name&team=` | `project.list` | `[{ id, slug, name, repo, artifactCount, openCount, updatedAt, restricted }]`, the projects with something visible, plus any the caller holds a grant on. `team` narrows to projects that team has, or holds an artifact in, for callers with `team.read`. |
| `GET /api/projects/:slug/artifacts?q=&status=all\|your_turn\|approved\|archived&sort=recent\|name` | `project.read` | `{ project: { slug, name, repo, restricted, canShare }, artifacts: [ArtifactCard] }`. 404 if nothing in it is visible and the caller holds no grant on it. |
| `GET /api/artifacts/by-slug/:project/:slug` | `artifact.read` | `Artifact`. If deleted: 410 `gone` with only `details: { deletedAt }` for a caller who passes the visibility rule in 04 with `deleted_at` ignored, otherwise 404. |
| `GET /api/artifacts/:id` | `artifact.read` | Same. |
| `PATCH /api/artifacts/:id` | `artifact.manage` | `{ visibility? }` |
| `GET /api/search?q=` | `home.read` | ⌘K and the Search tab: `{ artifacts, pages, comments, content }`, 20 each, only what the caller can see, leaving out archived artifacts (SPEC §5.5). `content` is words in the work itself, on the latest version: `{ id, project, projectName, slug, title, source, pageKey, ref, snippet }`, with `source` one of `block`, `frame`, `summary`, `tag`, `note`. 60 a minute per caller, shared with `/api/library/search`. |
| `GET /api/search/options` | `home.read` | Filter choices as `{ tag, space, owner, status }`, each a list of `{ value, label }`. Options come from readable live artifacts and their latest versions, plus the built-in review statuses and Me where applicable. |
| `GET /api/activity?filter=all\|agents\|people&before=` | `home.read` | Activity rows the caller can see. A team's name is left out for callers without `team.read`. |

Viewer search accepts `type`, `tag`, `space`, `owner`, and `status` as query parameters or tokens in `q` (for example, `type:docs tag:"Release notes"`). A token wins over the same parameter, and the last token of a kind wins. The filters combine with one another before the result limit. A filter can be used by itself to list matching artifacts. Tags match whole tags on the latest version, spaces match by slug or name, and owners match by ID, name, or `me`. Space picker values use `slug:<slug>` to match the exact slug, even when another space has that name. The publisher is the default owner. Status accepts a review state (`waiting`, `with_agent`, `approved`, `not_reviewed`, `being_made`) or the item's Status property. Prefix a property value with `property:` to disambiguate it from a review state.

`ArtifactCard` = `{ id, project, projectName, slug, title, cover: { renderHash, w?, h? } | { title, summary? }, pageCount, latestVersion, status: { kind: "waiting"|"with_agent"|"approved"|"not_reviewed", agent?, version? }, counts: { open, repliesToYou, changedFrames }, publishedBy, agent, publishedAt, archivedAt }`. `projectName` is the project's display name, here and in search results. Older servers omit it, so fall back to `project`, its slug.

`Artifact` = the card plus `{ visibility, publisherId, hasBackend, pages: [{ key, kind, title, group, changed: bool, open: int }], decision: { kind, note, version, by, at } | null, permissions: { comment, decide, manage, share, delete, purge } }`. `decide` is whether the caller may approve, request changes or resolve threads (`artifact.decide`); a viewer can hide those buttons with it. Older servers omit it.

## The library (agents)

Compact, paged answers for agents, which the CLI's `search`, `list`, `read` and `view` and both MCP servers use. Each works without an `artifact.json`. `:project` and `:slug` are names, not ids. All of them start from the same `can()` filter as the lists above, so a hidden artifact can't reach a count, a snippet or a summary. No answer gives a total.

| Method, path | Action | Notes |
|---|---|---|
| `GET /api/library/search?q=&project=&repo=&archived=&limit=&cursor=` | `home.read` | `{ cards: [LibraryCard], nextCursor }`, the best match per artifact, on the latest version of what the caller can see. Searches titles, slugs, tags, summaries, page and frame titles, article text, version messages, names and notes, and comments. Unquoted queries match any of the first 12 words, stemmed with Postgres's `english` configuration, and the last word is a prefix. A fully quoted query matches its whole phrase, with no word cap. Titles, slugs, summaries and tags also match as substrings. Distinct matching terms count across fields, including substring hits; all-term matches sort first, then greater term coverage, source score (title, tag, summary, page/frame title, body/note, comment), newest update and artifact id. The best hit per artifact uses term coverage, score and stable field tie-breakers; paging uses the same total order. Includes archived artifacts, with `outcome.archived` set, unless `archived=false`. 60 a minute per caller. |
| `GET /api/library/projects?repo=&limit=&cursor=` | `project.list` | `{ projects: [{ slug, name, repo, artifacts, updatedAt }], nextCursor }`, the projects with something visible, plus any the caller holds a grant on. `repo` takes any form of a git remote. |
| `GET /api/library/projects/:project?limit=&cursor=` | `project.read` | `{ cards, nextCursor }`, newest first. 404 if nothing in it is visible. |
| `GET /api/library/projects/:project/:slug?limit=&cursor=` | `artifact.read` | `{ card, pages: [{ key, kind, title, group, frames, blocks }], nextCursor }`. |
| `GET /api/library/projects/:project/:slug/pages/:page?limit=&cursor=` | `artifact.read` | `{ page, frames: [{ key, board, title, device, note }], nextCursor }`. |
| `GET /api/library/projects/:project/:slug/read?page=&version=&cursor=&chars=` | `artifact.read` | `{ project, slug, title, version, items: [{ page, kind, ref, title, text }], nextCursor }`. Paged by characters, 8,000 by default and 32,000 at most, so the cursor can stop inside a long block. |
| `GET /api/library/projects/:project/:slug/view?page=&frame=&size=&version=` | `artifact.read` | `{ page, frame, title, size, image }`. `size` is `thumb` (the default), `1x` or `2x`. `image` is a path under this API, for `GET /api/artifacts/:id/r/:hash?via=app`. An artifact with no frames gives its OG image. |
| `GET /api/library/projects/:project/:slug/bundle?version=` | `artifact.read` | `VersionBundle`, for `artifacts pull` and `export`: `{ project, slug, version, manifest, rebuilt, files: [{ path, hash, size, type, url }] }`. `url` is a presigned GET on the bucket, which needs no token and downloads as an attachment. `manifest` is the stored `artifact.json`, or, with `rebuilt: true`, a best guess for a version from before it was stored. |
| `GET /api/artifacts/:id/decisions` | `artifact.read` | `[{ version, kind, note, by, at }]`, newest first. |

`limit` defaults to 20 and stops at 50. Cursors are opaque.

`LibraryCard` = `{ project, slug, title, summary, tags, status, outcome: { decision, decisionVersion, openComments, archived }, latestVersion, updatedAt, match: { source, page, ref, snippet } | null }`. `status` is `ArtifactCard.status.kind`. `match.source` is `title`, `summary`, `tag`, `block`, `frame`, `page`, `note` or `comment`, and a snippet is at most 200 characters of plain text. `summary` falls back to the first block's text, then the version message, then frame titles, cut to 280 characters. Wiki cards also include `role` (`page` or `source`), `untrusted` and `origin` (a URL or null). Card origins are cut to at most 200 characters with a trailing `…`, preserving the URL prefix; full origins remain in wiki and links views. The summary and then the snippet are shortened further when needed to leave room for wiki metadata. A card is at most 1,800 characters of JSON, a test holds it there.

## Brand

| Method, path | Action | Notes |
|---|---|---|
| `GET /api/brand` | `brand.read` | `{ brand, fonts: [{ hash, url }] }`. `brand` is null for the default look; `url` is a presigned GET. |
| `PUT /api/brand` | `brand.apply` (a person) | `{ name, theme }`, set by hand in Settings, and applied at once. It's kept as a proposal with no sample, and saving a name again replaces that proposal. `fonts` is refused: `theme.font` and `theme.display` name a built-in font, or a family of the brand applied now, whose files stay. |
| `DELETE /api/brand` | `brand.apply` | Back to the default look. Proposals stay, so any can be applied again. |
| `PUT /api/brand/logo` | `brand.apply` | Raw square image body. Returns `{ url }` and publishes it as `logoUrl` in `/api/meta`. |
| `DELETE /api/brand/logo` | `brand.apply` | Removes the logo and returns `{ url: null }`. |
| `GET /api/images/:file` | none | Serves the current logo or profile picture by opaque version. |
| `GET /api/brand/proposals` | `brand.read` | The latest 50: `[{ id, name, brand, sample: { project, slug } \| null, proposedBy, agent, createdAt, appliedAt, current }]`. `current` is true for any that match the brand applied now. `sample` is null for a caller who can't see it. |
| `POST /api/brand/proposals` | `brand.propose` | `{ brand, project, slug, agent? }`, naming a published sample the caller may publish to. Each font's hash must be a file in its latest version → `{ id }`. Changes nothing until it's applied. |
| `POST /api/brand/proposals/:id/apply` | `brand.apply` (a person) | Copies it to `org.brand`, as often as you like. |

Logo and profile picture uploads accept PNG, JPEG or WebP identified by their bytes. Both dimensions must be at least 64 pixels. The body is limited to 1 MiB and a decoded image to 16 megapixels. The server normalizes a single frame to metadata-free WebP, at most 512 pixels on the longer side.

The viewer origin serves each upload at `/api/images/<version>.webp` with `Content-Type: image/webp`, `X-Content-Type-Options: nosniff`, a sandboxed CSP, an ETag and `Cache-Control: private, no-cache`. A replacement gets a new URL. Anyone holding a current URL can load it, including signed-out viewers. The server checks that the version is current before honoring a conditional request.

## Lifecycle: archive and delete

| Method, path | Action | Notes |
|---|---|---|
| `POST /api/artifacts/:id/archive` / `unarchive` | `artifact.archive` | |
| `POST /api/artifacts/:id/delete` | `artifact.delete` | Moves to Recently deleted; share links stop while it's there and work again if it's restored; `{ purgeAfter }`. |
| `POST /api/artifacts/:id/undelete` | `artifact.delete` | |
| `DELETE /api/artifacts/:id` | `artifact.purge` (a person, recent auth) | Purge now. Only from Recently deleted. |
| `GET /api/deleted` | `deleted.read` | Recently deleted artifacts and versions the caller deleted (admins: all). `[{ kind, artifact, version?, deletedBy, deletedAt, purgeAfter }]` |
| `GET /api/org/deleted` | `org.manage` | The organization’s recently deleted artifacts and versions, with the same list shape as `GET /api/deleted`. Requires an admin or owner session. |
| `POST /api/artifacts/:id/versions/:n/delete` / `undelete` | `artifact.delete` | Refused (409) for the latest or only version. |
| `DELETE /api/artifacts/:id/versions/:n` | `artifact.purge` | Purge one version now. |

Every write route below checks `archived_at` and answers 403 `read_only` for archived artifacts, except archive/unarchive, delete, data reads and exports.

## Sharing and access

| Method, path | Action | Notes |
|---|---|---|
| `GET /api/artifacts/:id/access` | `artifact.share` | `{ people, teams, inherited, links, project, canShareOutside }`. `project` is `{ slug, name, restricted }`. `people` were added directly. `teams` are `[{ id, slug, name, permission, viaToken, members }]`. `inherited` is everyone with access another way: `[{ id, name, email, role, level, via, sources: [{ slug, name }], capped }]`, with `via` one of `publisher`, `role` or `grant`, `sources` entries of `{ kind: "team"|"project", slug, name }`, and `capped` when their role holds them below what they were given. `level` comes from the same function as `can()`. `inherited` is empty for a token or a reviewer, because it's the people directory. |
| `POST /api/artifacts/:id/access` | `artifact.share` | `{ email, permission }` with `permission` in `view`, `comment`, `publish`. Existing member: added directly. Otherwise creates an outside `artifact` invite: `{ url }`. Adding someone outside, or inviting them, needs `artifact.share_outside`. `publish` is refused (400) for people outside the organization. Called with a token, the access or invite is marked `via_token`, so that person can comment but not decide or resolve; the same call by a person clears the mark (04). |
| `DELETE /api/artifacts/:id/access/:personId` | `artifact.share` | |
| `PUT /api/artifacts/:id/teams/:teamId` | `artifact.share` | `{ permission }`. A team with someone outside in it needs `artifact.share_outside`. A token may give `view` or `comment`, and gets 403 for `publish`. Its grant is marked `via_token`, cleared by a person granting it again, as for people above. |
| `DELETE /api/artifacts/:id/teams/:teamId` | `artifact.share` | |
| `POST /api/artifacts/:id/links` | `artifact.share_outside` (and `org.settings.linkSharing`) | `{ permission, expiresIn?: "1d"\|"7d"\|"30d"\|null }` → `{ link, url }` |
| `DELETE /api/artifacts/:id/links/:linkId` | `artifact.share` | Revoke; guests lose access at once. |
| `GET /api/projects/:slug/access` | `project.access.read` | `{ project, people: [{ id, name, email, role, permission, capped }], teams: [{ id, slug, name, permission, members }], inherited, impact: { loses, names, links, invites, tokens }, canChange }`. `impact` is what restricting does: how many people lose access, up to 5 of their names, live links and outside invites that stay, and organization tokens over all projects that stop reaching it. A token gets no `email` and an empty `inherited`. |
| `PATCH /api/projects/:slug/access` | `project.update` | `{ restricted, revokeLinks? }`. `revokeLinks` also revokes the project's share links, and pending outside invites to it or to anything in it. |
| `POST /api/projects/:slug/access` | `project.access.write` | `{ email, permission }`. Someone here gets the grant. Anyone else gets a `project` invite, an outside account with that grant: `{ url }`. Outside people can have `view` or `comment`; anything above is 400. |
| `PUT /api/projects/:slug/access/:subject` | `project.access.write` | `{ permission }`. `:subject` is `person:<id>` or `team:<id>`. |
| `DELETE /api/projects/:slug/access/:subject` | `project.access.write` | |

## Versions

| Method, path | Action | Notes |
|---|---|---|
| `GET /api/artifacts/:id/versions` | `artifact.read` | `[{ n, name, message, publishedBy, agent, publishedAt, restoredFrom, decision?, changes: { frames, blocks } }]` |
| `GET /api/artifacts/:id/versions/:n` | `artifact.read` | `{ n, pages: [Page], notes }`. `Page` for canvas: `{ key, kind, title, boards, frames: [{ key, board, title, device, x, y, w, h, contentHash, renders, live: bool, changed: bool }] }`; for article: `{ key, kind, title, htmlHash, outline, theme, blocks: [{ key, contentHash, changed }] }`, where `theme` is null or `{ accent?, font?, display?, radius? }` (05). |
| `PATCH /api/artifacts/:id/versions/:n` | `artifact.publish` | `{ name }` |
| `POST /api/artifacts/:id/versions/:n/restore` | `artifact.publish` | Publishes a copy as the next version (same `files`, `backend_hash`, frames, blocks), with `restored_from = n`; re-anchors threads; → `{ n }` |
| `GET /api/artifacts/:id/compare?from=&to=` | `artifact.read` | `{ frames: { added, removed, changed }, blocks: { added, removed, changed }, notes }`. `frames.regions` maps each changed frame (the first 40) to `{ before, after, regions }`: the two @2x render hashes and `[{ x, y, w, h }]` as 0–1 fractions, at most 12. A caller may have two compares with new diffs open at once (429 past that), and a closed request stops diffing. |

## Files and renders (viewer port)

| Method, path | Action | Notes |
|---|---|---|
| `GET /api/artifacts/:id/r/:hash` | `artifact.read` | A render or embed image. Checks the hash belongs to one of the artifact's live versions, then 302 to a presigned GET URL with `response-content-disposition=attachment` and the type it was stored with: a picture, a video or a sound in a page plays as usual, and the address opened by itself downloads. With `?via=app` (the service worker, 06) an `image/*` file up to 64 MB comes through the app instead, as an `attachment` with `nosniff`, never as a page; anything else still gets the 302. |
| `PUT /api/artifacts/:id/v/:n/cover/:pageKey` | `artifact.cover` | A 1280 × 800 WebP (up to 2 MiB) replaces the cover of an existing prototype page. Returns `{ hash, width, height }`. The version number, content and review state stay as they were. |
| `GET /api/artifacts/:id/v/:n/article/:pageKey` | `artifact.read` | The article's HTML as re-sanitized by the server at commit ([05](05-publish-and-storage.md#building-articles-cli)), fetched as text and never navigated to. Served as `Content-Type: text/plain; charset=utf-8` with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`, so a browser opening the URL directly can never render it on the viewer's origin. |
| `GET /api/threads/:id/crop` | `artifact.read` | 302 to the crop. |

**Presigned GET URLs** are signed for 24 hours with the signing time rounded down to the UTC day, so the same object gets the same URL all day and phones keep their cached copy. Responses from the bucket for `blobs/` carry `Cache-Control: public, max-age=31536000, immutable` (set as object metadata at upload).

## Publishing (CLI)

| Method, path | Action | Notes |
|---|---|---|
| `POST /api/publish/prepare` | `artifact.publish`, `project.publish` for a new artifact in an existing project, or `project.create` for a new project | Body below → `{ uploadId, artifactId, missing: [{ sha256, url, headers }] }`. Presigned PUTs valid 15 minutes. |
| `POST /api/publish/commit` | same | Body below → `PublishResult`. Someone outside a restricted project gets 409 `conflict`, "That project name is taken", whether or not the slug exists in it, so the answer confirms no more than a taken name. |

```jsonc
// prepare
{ "project": "camerabuddy", "projectName": "Camera Buddy", "repo": "zahin-mohammad/camerabuddy",
  "slug": "roadmap", "title": "Camera Buddy roadmap", "visibility": "org",
  "files": [{ "path": "mocks/body-01-onboarding.html", "sha256": "…", "size": 18342, "type": "text/html" }] }

// commit
{ "uploadId": "…", "message": "Move MF above the strip", "name": null,
  "notes": { "live-view": "Moved MF above the strip" }, "agent": "Claude Code",
  "summary": "The plan, research and mocks for Camera Buddy.", "tags": ["roadmap"],
  "files": { "<path>": { "hash": "…", "size": 1, "type": "…" } },
  "backendHash": null,
  "pages": [ /* Page records as produced by render, see 05 */ ],
  "frames": [ /* frame records */ ], "blocks": [ /* block records */ ] }

// PublishResult
{ "version": 5, "url": "https://art.zahin.ca/camerabuddy/roadmap",
  "changes": { "frames": { "added": [], "removed": [], "changed": ["live-view"] }, "blocks": { "changed": ["phase-1"] } },
  "threadsOnChanged": [3, 4, 6, 8], "orphaned": [], "uploaded": { "files": 7, "bytes": 421888 }, "reused": 214,
  "audience": "Design team and 2 people" }
```

`commit` also takes `summary` (a string up to 280 characters) and `tags` (up to 8 strings up to 32 characters), both optional, so an older CLI still publishes; `manifest/summary` is what asks for one (07). `prepare` normalizes `repo` to `owner/name` and drops anything else, credentials included.

A prototype page in `commit.pages` can carry `meta.cover: { hash, width, height }`. Its WebP is declared in `prepare.files` under `__renders/<hash>.webp` and uses the same upload and verification as frame renders. A client can omit the field. Older servers ignore it.

Commit checks: every path in `files` passes `isBundlePath` (400 `invalid`), every hash in `files` and every render hash is proved, either by a `blobs` row or by downloading the object, hashing it and comparing it with the declared hash and size (05, "Presigned URLs"; either mismatch answers 400 `invalid`, and only a wrong hash deletes the object), the artifact isn't archived or deleted (409 `slug_deleted` with details, or `conflict` for a caller who couldn't see it), and the caller may publish. It then creates the version, re-anchors threads, sets `latest_version`, writes activity, and returns. One commit at a time per artifact (Postgres advisory lock on the artifact id).

## Review

| Method, path | Action | Notes |
|---|---|---|
| `GET /api/artifacts/:id/threads?status=open\|fixed\|resolved\|all&page=&version=` | `artifact.read` | `[Thread]`, with comments. |
| `POST /api/artifacts/:id/threads` | `artifact.comment` | `{ pageKey, anchor, body, version }` → `Thread`. Canvas anchors trigger crop generation (05). A page key is up to 500 characters, a quote up to 10,000 and its prefix and suffix 500 each. |
| `POST /api/threads/:id/comments` | `artifact.comment` | `{ body, marksFixed?: bool, agent? }`. `agent` is the CLI's detected agent, kept only for CLI tokens. `marksFixed` is allowed for CLI tokens and the publisher: sets `status = fixed`, `fixed_version` = latest. A comment on a `fixed` thread by anyone but the fixer sets it back to `open`. |
| `POST /api/threads/:id/resolve` / `reopen` | `thread.resolve` (people only, never tokens) | |
| `PATCH /api/comments/:id` / `DELETE` | author only | Edit or delete your own comment within 24 hours. A token changes only comments written by a token; one written in a browser needs a browser. |
| `POST /api/artifacts/:id/decisions` | `artifact.decide` (people only) | `{ version, kind, note }` (note up to 10,000 characters) |
| `GET /api/artifacts/:id/status` | `artifact.read` | For `artifacts status`: `{ version, decision, decisionVersion, note, open: [Thread], fixedAwaiting: [Thread], audience? }`. `audience` says who can see it, in words, for callers with `artifact.share` and organization tokens. |
| `POST /api/artifacts/:id/seen` | `artifact.read` | `{ version, pageKey?, position? }` updates `views` or `guest_views`. `version` is capped at the latest; a position is kept only for a page the artifact has, up to 2,000 characters. |

`Thread` = `{ id, n, pageKey, anchor, anchorState, status, createdVersion, fixedVersion, author: { name, kind: "person"|"guest"|"agent" }, crop: url|null, comments: [{ id, author, agent, body, version, marksFixed, createdAt }], createdAt, resolvedAt }`.

## Data store (frontends, through the viewer)

The viewer calls these on behalf of a live frame (protocol in [08-micro-apps.md](08-micro-apps.md#the-bridge)). `:scope` is `shared` or `me`. All writes refuse archived artifacts with 403 `read_only`.

| Method, path | Action | Notes |
|---|---|---|
| `GET /api/artifacts/:id/data/:scope?prefix=&cursor=` | `data.read` | `{ keys: [{ key, etag, size, updatedAt }], nextCursor }` |
| `GET /api/artifacts/:id/data/:scope/:key` | `data.read` | `{ value, etag }`; 404 if absent. |
| `PUT /api/artifacts/:id/data/:scope/:key` | `data.write` | Body `{ value }`; headers `If-Match: <etag>` or `If-None-Match: *` → `{ etag }`; 412 on mismatch; 413 over limits. |
| `DELETE /api/artifacts/:id/data/:scope/:key` | `data.write` | Optional `If-Match`. |
| `GET /api/artifacts/:id/files/:scope` | `data.read` | List. |
| `PUT /api/artifacts/:id/files/:scope/:name` | `data.write` | Raw body with `Content-Type`; 10 MB default limit → `{ name, etag, size }` |
| `GET /api/artifacts/:id/files/:scope/:name` | `data.read` | 302 to a presigned GET with `response-content-type` and, for non-media types, `response-content-disposition=attachment`. SVG always downloads, because it can carry script. With `Accept: application/json`, `{ url }` instead, for the bridge. |
| `DELETE /api/artifacts/:id/files/:scope/:name` | `data.write` | |
| `GET /api/artifacts/:id/data-export` | `data.export` (publisher, admins) | `{ shared: {…}, me: { "<id>": { name, data: {…} } }, files: [{ scope, owner, name, url }] }` |
| `POST /api/artifacts/:id/data-clear` | `data.export` | `{ scope?: "shared"\|"me" }` |
| `GET /api/artifacts/:id/logs?version=&after=` | `data.export` | The backend's console output for the last 24 hours: `[{ id, version, level, message, requestId, createdAt }]`, oldest first. `after` is a log id, for `--follow`. |

`me` resolves to the caller's per-artifact pseudonym (a person or a share-link guest; see [08](08-micro-apps.md#request-flow)). Guests on a view-only link can read but not write.

## Content host (Live previews)

| Method, path | Notes |
|---|---|
| `POST /api/artifacts/:id/content-token` (viewer port) | Action `artifact.read`. `{ version }` → `{ base: "<CONTENT_URL>/t/<token>/v5/", expiresAt }`. Token format in 04. |
| `GET /t/:token/v:n/*` (content port) | Serves bundle files of version n by path: reads the blob (cached in memory by hash, LRU 64 MB) and returns it with its type. HTML is loaded whole, because the anchor script is added to it. Any other file over 8 MB never is: without a `Range` it's streamed from the bucket in 8 MB pieces, and with one the app reads only that range, where an open-ended range (`bytes=0-`) gets one 8 MB piece as a 206, which the browser follows up. Checks: valid token for this artifact and version; `Sec-Fetch-Dest` is `iframe` (or `empty`/`script`/`style`/`image`/`font` for sub-resources, and `audio`/`video`/`track` for media), never `document`, so it can't be opened as a top-level page. Spike S8 confirmed WebKit sends these values ([spikes.md](spikes.md#s8--live-frames-in-webkit)). |
| `ANY /t/:token/v:n/api/*` (content port, Phase 2) | Runs that version's backend in the sandbox ([08](08-micro-apps.md#request-flow)). Rate-limited per caller (04); bodies over `backendRequestBytes` get 413. `Access-Control-Allow-Origin: *`, no credentials, `OPTIONS` preflight answered. 404 if the version has no backend. |

**Access is re-checked on every content-port request,** not just when the token is minted. The token proves who the caller is; it doesn't grant access on its own. On each request the app checks, with a cache of at most 5 seconds:
- the artifact isn't deleted (archived is fine for reads; `api/` writes are then read-only)
- the version isn't removed
- the caller still has access: a person not removed and still able to see it, or a guest whose share link isn't revoked or expired

That's what makes "links stop at once" (SPEC §5.5) and "revoking a link cuts guests off" (SPEC §7.3) true for frames that are already open.

Live frames run in an iframe with only `allow-scripts`, so their document has an **opaque origin**. Every load from it is cross-origin, including its own module scripts, fonts and relative `fetch`. So:

Content-port responses always carry:
- `Access-Control-Allow-Origin: *` on **every** response, with no credentials. The path token is the permission.
- `Content-Security-Policy: default-src <CONTENT_URL>; script-src <CONTENT_URL> 'unsafe-inline' 'wasm-unsafe-eval'; style-src <CONTENT_URL> 'unsafe-inline'; font-src <CONTENT_URL>; img-src <CONTENT_URL> data: blob: <bucket origin>; media-src <CONTENT_URL> blob: <bucket origin>; connect-src <CONTENT_URL>; frame-ancestors <viewer origins>; base-uri 'none'; form-action 'none'; sandbox allow-scripts`. The content origin is named explicitly because `'self'` doesn't match for an opaque-origin document: in spike S8, WebKit refused the frame's own `fetch` under `connect-src 'self'`. With the origin named, module scripts, fonts, images, relative `fetch` and preflighted `api/` calls all worked.
- `Referrer-Policy: no-referrer`
- `X-Content-Type-Options: nosniff`

The CSP's `sandbox allow-scripts` forces an opaque origin on any document from the content host, however it was opened. So even if a page were opened at the top level, it couldn't register a service worker or read anything stored for the content origin. **Requests without `Sec-Fetch-Dest` are refused** (fail closed): every browser the viewer supports sends it (spike S8 for WebKit).

## Internal API (private network)

| Method, path | Caller | Notes |
|---|---|---|
| `POST /internal/jobs/:name` | `Authorization: Bearer <OPS_SECRET>` (operators and tests) | Run a job now: `purge`, `gc`, `expire`, `usage`, `digest` ([05](05-publish-and-storage.md#clean-up)) |

Backends don't use the internal API: they run in sandbox processes that talk to the app over IPC ([08](08-micro-apps.md#backends-the-sandbox-appsserversrcsandbox)).

## OAuth and the hosted MCP

Both are on viewer origins only, never the Live-preview origin. Issuer, resource and audience are the origin the client used, so each domain in `MORE_URLS` describes itself. Built against MCP revision `2026-07-28` (checked 2026-11-01).

| Method, path | Auth | Notes |
|---|---|---|
| `GET /.well-known/oauth-protected-resource/api/mcp`, `GET /.well-known/oauth-protected-resource` | none | RFC 9728: `{ resource, authorization_servers, scopes_supported, bearer_methods_supported }`. |
| `GET /.well-known/oauth-authorization-server` | none | RFC 8414, with `code_challenge_methods_supported: ["S256"]`, `client_id_metadata_document_supported`, and `authorization_response_iss_parameter_supported`. |
| `GET /api/oauth/authorize` | none | Checks `client_id` and `redirect_uri` first and answers 400 if they fail, without redirecting. Other failures redirect back with `error` and `iss`. A good request goes to the viewer's `/device/connect`. Needs `response_type=code`, S256 PKCE, and `resource` equal to this origin's MCP endpoint. 60 per IP per 15 minutes. |
| `GET /api/oauth/consent?<the same query>` | session | What the consent screen shows: `{ client, clientId, redirectHost, local, scopes, resource }`. |
| `POST /api/oauth/consent` | session, and a recent sign-in to approve | `{ approve, request }`. Checks `request` again → `{ redirect }`, with `code`, `state` and `iss`, or `error=access_denied`. |
| `POST /api/oauth/token` | none, form-encoded | `authorization_code` or `refresh_token`, for public clients. Access tokens last an hour; refresh tokens rotate. A code or refresh token used twice revokes the grant. Errors are RFC 6749's. 120 per IP per 15 minutes. |
| `POST /api/oauth/revoke` | none, form-encoded | RFC 7009: `{ token }`. Revoking a refresh token ends the grant. Always 200. |
| `POST /api/oauth/register` | none | RFC 7591, deprecated by MCP and kept for clients that need it. Public clients only; redirects must be https, or http on loopback. 20 per IP per hour. |
| `POST /api/mcp` | Bearer | Streamable HTTP, JSON responses, no sessions. An access token or a CLI or organization token. Up to 4 MB. An `Origin` that isn't a viewer origin gets 403, even with a good token. No valid token: 401 with `WWW-Authenticate` pointing at the metadata. Too little scope: 403 with `error="insufficient_scope"`. |
| `GET`, `DELETE /api/mcp` | | 405. |

**Protocol.** `2026-07-28` requests (`_meta` version, `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`) and the older handshake (`initialize`, for `2025-11-25`, `2025-06-18` and `2025-03-26`) both work. Headers that disagree with the body get 400 with `-32020`, an unknown version 400 with `-32022`, and an unknown method 404 with `-32601`. Methods: `server/discover`, `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`.

**Tools:** `artifacts_search`, `_list`, `_read`, `_view`, `_status`, `_comments`, `_reply`, `_versions`, `_publish_article`, `_publish_prepare` and `_publish_commit`, each a call to the same server functions as the routes above. `_status` carries `audience` on the same terms as `GET /api/artifacts/:id/status`, and publishing answers with it. They need `read`, except `_reply` (`comment`) and publishing (`publish`). Answers that can hold other people's text start with a block saying it's data, and each comment carries `untrusted: true` and `authorKind`. **Resources:** `artifacts://guides/<name>` and `artifacts://templates/<name>/<path>`.

**Publishing.** The client renders; the server runs no browser. `artifacts_publish_prepare` takes the fields `artifacts pack` prints, including `payload: { sha256, size }`. If the payload isn't in the bucket yet it answers `{ step: "upload_payload", plan }`; call it again after uploading, and it reads the payload (`PublishCommit` without `uploadId`, plus `declared`, the file list) and answers `{ step: "upload_files", uploadId, missing, plan }`. `plan` is a presigned GET of a JSON file of signed PUTs, so a long list never passes through a model. `artifacts_publish_commit` takes `{ uploadId, payload }`. The ticket is bound to that payload hash, the payload is proved by hash like any other blob, and the commit is the same code and checks as `POST /api/publish/commit`.

**Articles with no CLI.** `artifacts_publish_article` takes `{ project, slug, title, summary, markdown, tags?, message?, repo? }`: `summary` is required here, `markdown` is at most 1 MB and nests quotes, lists or directives at most 32 deep, and 30 a minute per token. The server builds the article with the CLI's own pipeline, and it goes through the same prepare and commit, so the same sanitizer and checks apply. It's for articles with text only: a local image, Mermaid, `::chart` or `::frame` is refused, and a remote image is dropped by the allowlist as usual. Images need `artifacts pack`. The artifact has one page, `doc`, and the tool won't replace an artifact with any other page. `artifact.json` and `doc.md` are stored, so `artifacts pull` works.

## Realtime and push (Phase 2)

| Method, path | Notes |
|---|---|
| `GET /api/events?artifact=<id>` | `artifact.read`. Server-sent events: `thread`, `comment`, `version`, `decision`, `data` (`{ scope, key, etag }`, `shared` only). They say something changed and hold no content. Fan-out across replicas with Postgres `LISTEN/NOTIFY`. Access is checked again on each 25-second heartbeat, with the caller as they are now, so a stream closes within one heartbeat of a removed person, an ended session, a revoked token or a lost team. A stream also closes after 5 minutes and the browser reconnects. 10 streams per caller. |
| `POST /api/push/subscribe` | `{ endpoint, keys }`; `GET /api/push/key` → `{ key }`, the VAPID public key. Only the HTTPS endpoints of Apple's, Google's, Mozilla's and Microsoft's push services are accepted, because the server POSTs to them. `keys.p256dh` must be an uncompressed P-256 point (65 bytes) and `keys.auth` 16 bytes, base64url. 10 devices per person; ended sessions' devices are removed daily. |
| `DELETE /api/push/subscribe` | `{ endpoint }` |

## Wikis

- `POST /api/wikis` (`project.create`): CreateWiki → WikiCreated, 201 when created, 200 when already visible or converted from a managed project (`created` says which). A request for a narrower audience than an existing wiki or project has answers 409 and changes nothing. Other conflicts answer 409 too.
- `GET /api/wikis/:slug` (`project.read`): WikiSpace with visible rules, pages, sources, log and garden findings. Ordinary projects answer 404, saying the project isn't a wiki.
- `GET /api/artifacts/:id/links` (`artifact.read`): ArtifactLinks with outgoing targets, backlinks and sources. Hidden targets look missing.

See [12-wikis.md](12-wikis.md) for the wiki contract.

## Native board API

[14 Boards](14-boards.md#http-api) defines board read, operations, suggestions, assets, capture and checkpoint routes. `POST /api/boards` creates an eligible wiki canvas page. Object reads default to checkpoints; `draft=1` requires edit access. Suggestion previews and decisions enforce the page visibility before returning batch data. Board runs use the existing document run endpoints.

`GET /api/me` includes `scopes` for token callers. People sessions omit it. This lets clients diagnose a missing `edit` scope before attempting an edit.

## Librarian foundation (Phase 4 slice 1)

All routes below require an admin/owner browser session authenticated within ten minutes, the normal API version/CSRF chain, and return `Cache-Control: no-store`. CLI, OAuth, organization tokens, guests and content callers are refused.

| Method and path | Action | Body / response |
|---|---|---|
| GET `/api/librarian/config` | `librarian.manage` | Safe LibrarianConfig from 15; no key suffix or envelope |
| PUT `/api/librarian/config` | `librarian.manage` | Full editable config plus expectedGeneration; safe config, 200 |
| PUT `/api/librarian/key` | `librarian.manage` | key (1–4096 characters), expectedGeneration; 204 |
| DELETE `/api/librarian/key` | `librarian.manage` | expectedGeneration; 204 |
| GET `/api/librarian/runs` | `librarian.logs` | `{runs}` latest 50 sanitized runs |
| GET `/api/librarian/runs/:id` | `librarian.logs` | sanitized run or 404 |
| POST `/api/librarian/runs/:id/cancel` | `librarian.manage` | idempotent `{ok:true}`, 200 |

Generation mismatches return 409 conflict; invalid settings return 400 invalid. Every config/key change fences and cancels active work transactionally. Key writes always disable. Enabling requires the global ceiling, decryptable key and separately provisioned identity/rate card; this foundation has no provisioning API, scheduler dispatch or provider adapter. Saving settings cannot approve a new model's pricing. Run results have empty resource-id arrays until workers implement permission-filtered results. Cursor pagination and event routes remain deferred; this is explicitly a bounded latest-runs view. `/internal/jobs/librarian` uses the existing OPS guard and only recovers expired leases, with no egress.

Librarian additive integration routes: `PUT /api/librarian/provision` uses the same recent-auth session-only manage/CSRF/no-store guards as key settings. Body is `{expectedGeneration, model, rateCard:{input,output}}`; rates are positive decimal integer strings in microdollars per million tokens. It rotates a credentialless Librarian org-token identity, approves that model/rate pair, fences existing work and stays OFF. No bearer or pricing discovery is returned. Model changes through config invalidate the previous rate card. `GET /api/librarian/runs` uses an opaque UUID `cursor`, returns at most 50 runs and optional `nextCursor`; ordering is started_at/id descending. `GET /api/librarian/runs/:id/events` uses the same cursor convention, 100 events maximum, descending created_at/id, and returns only id/code/createdAt. Proposal result ids require current project.publish individually; no edit/question ids are recorded yet. Run metadata access confers no content permission.

Inbox/upload/list/detail/cancel routes from the ingestion module are registered on the standard API chain. They accept/queue while OFF, but registration does not supply an extractor, immutable-source creator, or provider worker. Ingestion uses authoritative `project.publish` plus selected-wiki and submitter ownership checks; no `librarian.submit` action exists.

Proposal routes use `project.publish` and additionally require a person session and current visibility of every same-wiki citation. All return no-store and use the normal CSRF chain. GET `/api/wikis/:slug/proposals/:id` returns the strict shared LibrarianProposal shape. POST `.../:id/reject` accepts `{expectedStatus:"open"}`, atomically rejects under the proposal row lock, and replays rejection idempotently. POST `.../:id/create` accepts `{expectedStatus:"open",requestId:UUID}` but currently returns 409 for an open proposal because transactional article creation remains unavailable; no artifact is created. A previously created proposal returns its original artifact id after current authorization. Inbox detail returns authorized `proposalIds` and optional `runId`.
