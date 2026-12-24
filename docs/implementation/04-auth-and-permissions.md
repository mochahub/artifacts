# 04 · Sign-in, callers and permissions

**Contract document.** This file owns the caller types, cookie and token formats, token scopes, the permission actions and their matrix. Behaviour comes from SPEC §7.3, §7.4 and §5.5.

## Callers

Every request resolves to exactly one caller before any route code runs (`apps/server/src/auth/resolve.ts`):

| Caller | How it's recognised | Acts as |
|---|---|---|
| `person` | `art_session` cookie → `sessions.token_hash` (not expired; person not removed) | That person, with `recentAuth = now - auth_at < 10 min` |
| `cliToken` | `Authorization: Bearer art_…` → `tokens` where `kind = cli` | The token's person, limited to the token's scopes; never `recentAuth` |
| `orgToken` | Same header, `kind = org` | The organization, limited to scopes and `project_ids` |
| `cliToken` (connector) | Same header, `kind = oauth`, only at `POST /api/mcp` on the origin in its `audience`, with its grant not revoked | The person who consented, limited to the granted scopes |
| `guest` | `art_guest` cookie → `guests`, plus the share link being used (from the route's artifact and the guest's `guest_links`) | A named guest with the link's permission on that one artifact |
| `content` | Path token on the content port | The caller recorded in the token, for one artifact version |
| `anonymous` | Nothing | Only public routes (health, meta, sign-in, invites, share-link preview) |

Precedence when several are present: Bearer token, then session cookie, then guest cookie. A request with both a session and a guest cookie is the person.

## Secrets and formats

- **Session cookie** `art_session`: 32 random bytes, base64url. `HttpOnly; Secure; SameSite=Lax; Path=/` (`Secure` is left off only on a plain-http viewer origin, where browsers would drop the cookie: local Compose, dev and e2e), host-only on the viewer domain that set it, `Max-Age` 30 days, refreshed when `last_seen_at` is more than a day old.
- **Guest cookie** `art_guest`: same format and flags, `Max-Age` 90 days.
- **Tokens** (`art_` + base32 of 32 bytes), **invite**, **reset** and **share link** secrets (32 bytes base64url), and **device codes**: stored as SHA-256 hex. Compared by hash lookup, which avoids timing leaks. An artifact's main share link is also stored encrypted, with key = HKDF(`SESSION_SECRET`, info `"share-link"`), so it can be shown again (16).
- **`SETUP_TOKEN`**: compared with `crypto.timingSafeEqual` on equal-length buffers.
- **Content tokens** (path capability, SPEC §7.3):
  - **Format:** `base64url(payload).base64url(HMAC-SHA256(key, payload))`, with key = HKDF(`SESSION_SECRET`, info `"content"`).
  - **Payload:** `{ a: artifactId, v: version, c: { kind: "person"|"guest", id, name, canComment, isPublisher }, exp }`.
  - **Lifetime:** 2 hours. The viewer mints a new one when it reloads a frame.
  - **Not a grant on its own:** every content-port request re-checks that the artifact and version are live and that the caller still has access (cached at most 5 seconds; [03](03-api.md#content-host-live-previews)). Deleting an artifact, removing a person or revoking a link stops open frames within seconds.
  - **Scope:** only valid on `/t/<token>/v<v>/` for that artifact.
- **`OPS_SECRET`**: a template-generated random string on the app only, for `/internal/jobs/*`.
- **Backend sandboxes** hold no secrets: they run in child processes with no secrets in their environment (just `BUN_BE_BUN=1`), and their `env.DATA` calls are scoped by the app to the request in flight ([08](08-micro-apps.md#backends-the-sandbox-appsserversrcsandbox)).
- **Rotating `SESSION_SECRET`** invalidates open content tokens and publishes under way, and nobody can be shown a main share link made before it. Those links keep working until each is reset. Sessions and tokens are stored as plain hashes, so nobody is signed out. Caller pseudonyms use `org.pseudonym_key` (02).

## Passwords

- argon2id with `Bun.password.hash(password, { algorithm: "argon2id" })`. Bun's defaults are 64 MiB of memory and 2 passes.
- At least 12 characters and at most 256. No other composition rules. At sign-in and re-authentication a longer password is refused as wrong without being hashed or counted against the account.
- Rate limits, kept in memory per process:
  - 5 failures per account per 15 minutes, then 1 attempt per minute, doubling to a 1-hour cap
  - 30 attempts per IP per 15 minutes
- Changing or resetting a password ends every other session of that person, and every reset link of theirs that is still unused.
- A reset link works only while whoever issued it could still issue it: they are still here, still an admin or owner, and may touch the person's role now (only an owner touches an owner). Changing someone's role ends the unused reset links made for them, so a link made for a member never opens an admin's account. The setup token's recovery links have no issuer and aren't affected.
- A **reset** (through a reset link, which is also how `POST /api/recover` ends) goes further, because it is the way back from a suspected takeover. It ends every session, revokes every CLI token of that person (`revoked_at`, as `DELETE /api/tokens/:id` does) and deletes every passkey and linked Google account of theirs. It also revokes the unused invites and reset links issued as that person, and denies a device code they approved that no CLI has collected yet. So nothing an attacker holds survives, apart from an account someone already made with an invite: check the People page. The person signs in again with the new password and registers passkeys and CLI logins afresh. Organization tokens aren't personal and are untouched. A routine password change by a signed-in person leaves their CLI tokens and passkeys as they are.

## Removing a person

`DELETE /api/people/:id` sets `removed_at` and, in the same transaction, ends everything that person could still act through:

- their sessions and their own tokens (`tokens.person_id`), as `revoked_at`
- their `team_members` rows, their own `project_access` rows and their `identities`

- the invites and reset links they issued that are still unused
- the **organization tokens they created** (`tokens` with `kind = org` and `created_by` = them), as `revoked_at`, so a token an admin made can't outlive the admin
- the **share links they created** (`share_links.created_by` = them), as `revoked_at`, the same as revoking the link from the Share sheet. A guest's access is read from the link on every request, so guests who came in by those links lose access at once; nothing else is needed.

Links and tokens made by other people are untouched. A fresh link for a pending invite (`POST /api/invites/:id/link`) counts as made by whoever asked for it: the invite then names them as its inviter, and it ends with their access as their own invites do.

Accepting an invite and revoking it are decided on the invite's row, so exactly one wins. An accept needs the invite unaccepted, unrevoked, unexpired and still on the link that was opened; a revocation needs it unaccepted, and answers 409 if an accept got there first.

**Losing admin** (`PATCH /api/people/:id`, from admin or owner to member or reviewer) ends what only an admin may issue: their unused invites and reset links, and the organization tokens they created. Any of them would hand the same power back. The viewer says so before the change is made. Their share links stay, because a member may make those.

**Requests already open.** A request's caller is read before its body arrives, so a reset, removal or role change can land while it waits. Every write that makes or changes a sign-in, a connector, an invite, a reset link, an organization token or a role therefore runs in one transaction that first locks the caller's `people` row and reads their session or CLI token, `removed_at` and role again. A reset, a removal and a role change hold the same row, so one always sees the other: a request that finishes after them answers 401 or 403 and writes nothing. A sign-in does the same under that lock, and only succeeds if the password, passkey or Google account it proved is still there.

## Passkeys (WebAuthn)

Libraries: `@simplewebauthn/server` and `@simplewebauthn/browser`.

- **RP ID:** `org.home_domain` by default.
- **Expected origins:** every viewer origin (home, `PUBLIC_URL`, `MORE_URLS`).
- **Expected RP IDs on verification:** the home domain plus every other viewer hostname, so passkeys made without Related Origin Requests on another domain still verify. Each passkey stores its `rp_id`.
- **Related Origin Requests** (SPEC §7.3):
  - The home domain serves `/.well-known/webauthn` listing the other viewer origins.
  - The server refuses to start if `CONTENT_URL`'s host is a viewer host or would be listed.
  - At startup it logs a warning if `CONTENT_URL` and a viewer domain share a registrable domain, because they'd be the same site.
- **Browser capability:** the viewer calls `PublicKeyCredential.getClientCapabilities?.()`. If `relatedOrigins` is false or missing and the page isn't on the home domain:
  - Sign-in shows "Sign in on <home domain>", which opens the home domain.
  - Registration offers to create the passkey for the current domain instead.
- **Discoverable credentials** (`residentKey: "required"`), so sign-in needs no email first.
- **User verification is required** (`userVerification: "required"` in options, and `requireUserVerification: true` when verifying, for registration and sign-in). A passkey can be someone's only credential, so it has to prove the person and not just the device.
- **Challenges** live in `webauthn_challenges` for 5 minutes and are single use.

## Google sign-in

Optional. Sign-in is email with a password or a passkey, or Google once an admin turns it on. With it off, its routes answer nothing and the sign-in page doesn't change.

- **Setup:** the client's ID and secret come from `artifacts setup` or Settings, Sign-in. They're stored in `org`, never returned by an API, and not encrypted with `SESSION_SECRET`. There's one redirect URI per viewer origin, including the home domain, because session cookies are host-only and Google matches exactly. Google can only be turned on after a round trip by the admin who turns it on, and new credentials turn it off.
- **The flow:** authorization code with PKCE (S256), `state` and `nonce`. `state` is single use, held for 10 minutes in `google_states`, and bound to the browser by the `art_google` cookie, whose hash is on the row: without that, someone could send a callback link and sign a person into the sender's account. It's `HttpOnly`, host-only and `SameSite=Lax`, because Google's redirect back is a navigation from another site.
- **The ID token** comes straight from Google's token endpoint over TLS, so no JWT library or signature check is needed. `iss`, `aud`, `azp`, `exp` and `nonce` are checked, and `email_verified` must be true.
- **Accounts match on `sub`,** because `email` can change and isn't unique.

| Situation | Result |
|---|---|
| Known `sub` | Signed in |
| Email matches an existing person | "Sign in once the usual way to connect Google." Linked from Settings after that, with a recent sign-in. |
| On an invite link, and the Google email matches the invite | Account created, linked |
| On an invite link, and the email differs | Refused |
| Workspace auto-join is on, the `hd` claim is that domain, and nobody here or removed has the email | Account created with the chosen role and teams, linked |
| No match | Refused: "Ask an admin for an invite." |

**Email alone never links an existing account.** Nothing proves that a person owns their email (SPEC 7.3). A member could invite `victim@acme.com` as an outside person, accept the link themselves and keep the 30-day session, so linking automatically would hand the real person an account the attacker can still enter. A link happens only while accepting an invite, or for a person with a recent sign-in, in the session that started the round trip. Someone with no password or passkey asks an admin for a reset link first.

**Workspace auto-join** is opt-in, off by default, and set only through `PATCH /api/org/google`. It checks the `hd` claim and never sends the `hd` parameter. `gmail.com` and `googlemail.com` are refused when it's set and again when it's used. The role is `member` or `reviewer`. Someone an admin removed can't come back this way, by their email or by any Google account they had linked: removal keeps a hash of its `sub`.

**Re-authentication.** A Google round trip counts as a recent sign-in, with a passkey offered first when there is one. Google doesn't document `prompt=login` or `max_age`, so it uses `login_hint=<sub>` and `prompt=select_account`, requires the same `sub`, and is bound to the current session. That proves a live Google session in this browser, which is weaker than a password. Because it's a redirect, the person comes back to the same page and taps again.

**Known limit.** Suspending someone in Google Workspace doesn't reach Artifacts. Their session lasts up to 30 days from last use, and CLI tokens continue. Offboarding still means removing them here.

## Sessions and "recent sign-in"


- A session is created by password, passkey, Google, invite acceptance, reset, or setup. Each sets `auth_at = now`.

- These actions need `recentAuth`: adding or removing a passkey, changing a password, creating an org token, purging (artifact or version), and approving a device code. The API answers 401 `recent_auth_required`. The viewer then shows a re-auth sheet (a passkey, a password → `POST /api/auth/reauth`, or a Google round trip) and retries. It offers what the person has, with a passkey first. Connecting Google and changing the Google client need a recent sign-in too.
- Sessions are per domain (host-only cookies), so another viewer domain means signing in again.

## Setup mode

- **When:** while `org` has no row, the server is in setup mode.
  - `GET /api/health` reports `setupMode: true`.
  - The viewer SPA shows only the "Almost ready" page (board 6, screen 1).
  - Every `/api/*` route except health, meta and setup answers 503 `setup_mode`.
- **`POST /api/setup`:**
  1. Checks `SETUP_TOKEN`.
  2. In one transaction, creates `org` (with `home_domain` = request host), the owner, their password and a CLI token.
  3. Leaves setup mode.

  It answers 409 once an owner exists, before it looks at the token, so it can't be used to test guesses; in setup mode, wrong tokens are limited to 20 per IP per hour.
- **`POST /api/recover`:** with a valid `SETUP_TOKEN`, issues a one-hour reset link for an existing owner. It's written to activity as `recovered`.

## Device flow (`artifacts login` and `artifacts setup <url>` for teammates)

1. **The CLI starts it:** `POST /api/device/start` → prints `userCode` and opens `verificationUrl`.
2. **The person approves in the browser:** they sign in if needed, see the client name, agent and code (board 6, screen 7), and approve with a recent sign-in.
3. **The CLI collects the token:** it polls `POST /api/device/poll` every `interval` seconds, and on `approved` stores the token in the OS keychain ([07-cli-and-skill.md](07-cli-and-skill.md#credentials)).
4. **Expiry:** codes expire after 10 minutes and work once.

## Agents are shown as agents

Anything a token writes is marked: comments, versions and activity carry an agent name, which is the client's own if it sent one and `agent` if not. APIs and the viewer show it with its person ("Zahin's agent", "Zahin's Claude Code"). The name is the client's claim; the person is the token's. Only a browser session writes as a person. Tokens can't approve, request changes or resolve at all (below).

## OAuth (connectors)

Our server is its own OAuth 2.1 authorization server, on the sign-in above. No outside provider is involved, and a token we didn't issue is never accepted: tokens are looked up by hash, so there's nothing to validate one against.

- **Consent:** a screen at `/device/connect` in the viewer, needing a session and a recent sign-in. It shows the client's self-reported name as a claim, the redirect's host, and a warning when that's this machine, because a metadata document can't stop something local from claiming a name.
- **Scopes:** `read`, `comment` and `publish`, never `manage` or `data`. So a connector can't archive, delete, share or export. Resolving, deciding and purging are for people anyway.
- **Audience:** every access token is bound to `<origin>/api/mcp`. Anywhere else, including the rest of this API and the same path on another of this deployment's domains, it's a 401. There's no token passthrough: the server calls no upstream API.
- **Redirects** match exactly, apart from a loopback port (RFC 8252). Only https, or http to loopback. A bad client or redirect never redirects.
- **PKCE** is S256 only. A failed exchange burns the code.
- **Origin:** `POST /api/mcp` refuses a foreign `Origin` even with a valid token, which the CSRF rule below exempts. It's what stops DNS rebinding from a browser.
- **Rotation:** each refresh issues a new refresh token. One used twice, or a code used twice, revokes the grant, and so everything from it.
- **Client ID Metadata Documents:** a URL `client_id` is fetched only over https, on the default port, to public addresses (an IPv4 address carried inside an IPv6 one is checked as well), with no redirects, 5 seconds and 64 KB at most, and is kept an hour. A document must name its own URL. A hostname could resolve differently between the check and the fetch, because Bun can't pin an address; the document is never shown to the caller, and only its name and redirects are used.
- **Revocation:** Settings, Sign-in lists each grant as a connector. Removing a person or resetting their password ends theirs.

CLI tokens work as a static bearer at the same endpoint, for clients with no OAuth (Codex's `bearer_token_env_var`, Claude Code's `--header`).

## Token scopes

| Scope | Allows |
|---|---|
| `publish` | `publish/*`, version names, restore |
| `comment` | Read threads, comment, reply, mark fixed |
| `read` | Read artifacts, versions, status, data export (publisher only) |
| `manage` | Visibility, sharing, archive/unarchive, delete/undelete (never purge) |
| `data` | `artifacts data` commands, `artifacts logs` |
| `org` | Org-token only: create projects |
| `edit` | Edit wiki pages: read drafts, operations, checkpoints, runs ([13](13-editing.md#permissions)). Never accept, maintain or grant edit |

- **CLI tokens** from the device flow or setup get `publish comment read manage data`.
- **Org tokens:** the admin picks scopes and projects.
- **What no token can do:** resolve threads, decide (approve or request changes), accept or reject a suggestion or a run, mark a page agent-maintained, grant `edit` (13), purge, change roles or remove people, manage org settings, or approve devices. An admin's CLI token can print invite and reset links (`people.invite`), because the CLI is how SPEC §10 says that's done. Those are people-only actions (SPEC §5.5, §6). A token must not mint itself a browser session, which can do what no token may, so it can invite only members and reviewers (and get a fresh link for one of those), and can't issue a reset link for an admin, an owner, itself, or anyone who leads a team or manages a project. Those come from the viewer. Someone who joins through an organization invite a token made, or one a token gave a fresh link, is marked (`people.via_token`): their role alone then doesn't let them decide or resolve, as a person's own invite would, until an admin confirms them from the People page (`PATCH /api/people/:id`, which clears the mark).

## The permission function

One function decides everything: `can(caller, action, resource) → boolean`, in `apps/server/src/auth/can.ts`. Every route calls it, and so does minting content tokens and scoping backend `env.DATA` calls. It never throws, and it logs denials at debug level with the reason.

The resource is an artifact (with its project, visibility, publisher, `archived_at`, `deleted_at`, access list and links), a thread, a person, or the org.

### Visibility first

Can the caller see an artifact at all (`artifact.read`)?

| Caller | Can see when |
|---|---|
| owner, admin | Always, including `me` artifacts and restricted projects (admins manage the deployment) |
| member, reviewer | `visibility = org` in an open project, **or** they published it, **or** they're in `artifact_access`, **or** a team they're in has the artifact, **or** they hold a grant on an `org` artifact's project |
| outside | They're in `artifact_access`, or a team they're in has the artifact, or they hold a grant on an `org` artifact's project |
| guest | Their `guest_links` row for a link on this artifact is unexpired and the link isn't revoked or expired |
| cliToken | As its person, and the token has `read` |
| orgToken | `visibility = org`, it has `read`, and it reaches the project: named in its `project_ids`, or any open project when that's null, or a project it created |
| content | The token's artifact and version |

**What a person can do with an artifact** comes from one function, `effective()` in `can.ts`, and the first of these that applies wins:

| # | Rule | Result |
|---|---|---|
| 1 | Owner or admin | Everything, including restricted projects and `me` artifacts |
| 2 | Publisher, or a member with `manage` on the project, for `org` artifacts | Manage the artifact |
| 3 | In `artifact_access` | Exactly that level |
| 4 | Anything else | The highest of: `comment` for a member or reviewer on an org-visible artifact in an open project, project grants, and team grants on the artifact |

Reviewers and outside people stop at `comment`, however a grant was made, including a project `manage` grant. Grants only add, apart from rule 3: a direct `view` row is how to narrow one person, and it holds against a team's `comment`. An artifact's resource carries `inherited`, one row per person, expanded from teams and the project when it's loaded, so callers build nothing and a push to many people needs no query per person. `level` is the best a grant gives, and `confirmed` is the best one a person made. Someone who published and was then made a reviewer keeps managing their own artifacts, as they always have.

**Project levels:**

| Level | On a project | On an artifact |
|---|---|---|
| Can view | See its `org` artifacts | See it |
| Can comment | Also comment, approve and resolve | Same |
| Can publish | Also add **new** artifacts | Also publish new versions |
| Can manage | Also publish to any artifact, archive and delete, and change who has access | Not offered: the publisher and project managers hold this |

Project "Can publish" doesn't allow new versions of other people's artifacts: a new version can carry a backend, and a backend can read every person's `me` data. On one artifact it counts as a comment. Project grants never reach `me` artifacts. Purging stays with the publisher and admins, and so does `data.export`.

**Tokens stay narrower than their person.** Project `manage` works in a browser session only. A CLI token gets `comment` from it, still manages only what its person published, and can't publish to anyone else's artifact. One exception: a token with `publish` may turn a project its person manages into a wiki (12), so an agent can set one up where the work already is. That can't be undone, and "Can publish" on the project then also means editing its pages.

**Open and restricted projects.** A project is open to the organization unless `projects.restricted` is set. A restricted project is visible only to admins, its grant holders, publishers of artifacts in it, and people added to one of its artifacts; those last two see only those artifacts. Links and outside invites (`artifact.share_outside`) need project `manage` there, in a browser, or a link would undo the restriction. So does moving an artifact to another project, open or restricted: it leaves the restriction behind.

**Organization tokens.** `project_ids = null` means every open project, so restricting a project takes it away from broad tokens, and that failure is visible. A restricted project must be named on the token. A token always reaches a project it created itself (`projects.created_by_token`), or CI would fail on its second run when `defaultProjectAccess` is `restricted`. Admins manage those projects, since no person created them.

**Teams.** Anyone in a team gets what the team was given, including people added later, on an artifact or a whole project. Outside people can be in a team, capped as above. Tokens can't change teams, memberships, project access or restriction, so only a person can add one. Leads add and remove members of their own team, except that adding an outside person to a team that reaches a restricted project, through the project or one of its artifacts, takes project `manage` there, as sharing outside does. A lead must be a member or above: leading hands out access, which a role capped at commenting shouldn't do. A lead who becomes a reviewer stops leading without anything being deleted.

**Access a token granted** (`artifacts share --invite`, `--add` or `--team` run with a CLI token) is stored with `via_token = true`, on the invite and on the `artifact_access` or `artifact_team_access` row it becomes. An agent could otherwise invite an address it controls, open the link itself, and approve its own version. Such a person can read and comment as the permission allows, but `artifact.decide` and `thread.resolve` (which includes reopening) are refused with `forbidden` while the row is all their right to comment rests on. A person with any other right to comment that a person gave is unaffected: a role (owner, admin, the publisher, or a member or reviewer on an org-visible artifact, unless they joined through a token's organization invite and no admin has confirmed them yet), a direct row, or a team's row. So a token-made grant tied with a person-made one can't block them. A person creating or changing the row (the Share sheet adding the address again, with any permission) sets `via_token = false`, which is the confirmation. A token repeating a grant with the same permission leaves the flag as it is; a token changing the permission sets it. The artifact answer reports `permissions.decide` so the viewer can hide the buttons.

Someone in `artifact_access` with `view` can only view, whatever their role: on a `me` artifact, a member added with `view` can't comment.

Deleted artifacts (`deleted_at` set) are invisible to everyone except in `GET /api/deleted` and undelete/purge, for their deleter and admins. The only other trace is for a caller who passes the table above with `deleted_at` ignored: they get 410 `gone` on its page and `slug_deleted` on its slug (03). Everyone else gets 404 and plain `conflict`, as if it had never existed.

### Actions

| Action | Who (after visibility) |
|---|---|
| `account.read` | Any person caller: a session or a CLI token |
| `account.manage` | A person in a browser session, never a token: their sessions, password, passkeys, approving devices |
| `profile.manage` | A person in a browser session or a guest with an active share link to a non-deleted artifact. Changes are scoped to the caller's own picture. |
| `home.read`, `project.list`, `project.read` | Any person caller; tokens with `read` |
| `artifact.read` | Visibility rule above |
| `artifact.comment` | owner, admin, member, reviewer; outside and guests with `comment` permission; cliToken with `comment`; orgToken with `comment` and an explicit `project_ids` entry for the visible artifact’s project. Not on archived artifacts. |
| `thread.resolve`, `artifact.decide` | People only (not guests, not tokens) who can comment, except someone whose only right to comment is access a token granted (`via_token`, below) |
| `artifact.publish` | The publisher, admins, owner; members the publisher or an admin added with `publish` in `artifact_access`; cliToken (`publish`) as its person, when that person may publish; orgToken (`publish`, project allowed). Reviewers and outside people never. Not on archived artifacts. Publishing a backend can read every person's `me` data, which is why this isn't open to every member. |
| `artifact.cover` | Callers who may publish to the artifact or edit it with `artifact.edit`. The action applies to prototype cover images on active artifacts. |
| `project.create` | Members and up; tokens with `publish` (cli) or `org` (org token) |
| `project.read` | On a project: anyone who can see it, as above. Without one, as `home.read`. |
| `project.publish` | Add a new artifact to a project: members and up in an open project; `publish` or above in a restricted one, and admins; cliToken with `publish` as its person; orgToken with `org`, where it reaches the project; for a wiki, `publish` plus an explicit `project_ids` entry also suffices |
| `project.access.read` | `manage` on the project, admins, owner; a cliToken with `read` as its person, which gets the grants without addresses or who's in each team |
| `project.access.write`, `project.update` | `manage` on the project, admins, owner, as people. Never a token. |
| `artifact.manage`, `artifact.share` | The publisher, admins, owner, and members with `manage` on the project as people; cliToken with `manage` as the publisher. `share` also requires `org.settings.linkSharing` for links. Only these callers can add someone with `publish`, and only organization members can receive it. |
| `artifact.share_outside` | Links, outside invites, adding an outside person, sharing with a team that has one in it, and moving an artifact out of a restricted project. As `artifact.share` in an open project. In a restricted one: admins, owner and members with project `manage`, as people. |
| `artifact.archive`, `artifact.delete` | Same as `manage` (archive and delete are undoable) |
| `artifact.purge` | The publisher or an admin, as a **person** with `recentAuth`. Never a token, and not a project manager, who can delete but not erase. |
| `deleted.read` | People, and cliTokens with `manage`: their own deletions, and a removed version only while they could still restore it (`artifact.delete` on its live artifact); admins: all. Agents can undelete, so they need to find what they deleted. |
| `data.read` | Anyone with `artifact.read` (for `me`, only their own key space) |
| `data.write` | Anyone except orgToken with `artifact.comment`, on their own `me` space or `shared`. Not on archived artifacts. A backend's `env.DATA` writes follow the same rule for the caller of that request: read-only for viewers and on archived artifacts (08). |
| `data.export` | The publisher and admins (people or cliToken with `data`) |
| `org.read` | Admins, owner |
| `org.manage`, `people.manage`, `tokens.manage` | Admins, owner (people only) |
| `people.read` | Admins, owner; an admin's cliToken with `read` |
| `brand.read` | As `home.read`: what renders use. |
| `brand.propose` | Members and up; cliToken with `publish`. A proposal changes nothing. Not org tokens, which have no person to answer for it. |
| `brand.apply` | Setting a brand by hand, applying a proposal, clearing the brand, or changing the organization logo. Admins, owner, as people. Never a token: it changes how everyone's work looks, and an agent's scopes hold only what a person can undo for one artifact. |
| `people.invite` | Admins, owner; an admin's cliToken with `manage`. `artifacts org invite` and `org reset-link` need this (SPEC §10). A token can't invite anyone into a team. |
| `people.search` | Members and up, as people. Names and emails, outside people included, because a picker needs them. Never a token: the directory doesn't go to agents. |
| `team.read` | Members and up; cliToken with `read`. A token sees a team's name, size and shared work, not its members. |
| `team.manage` | Admins, owner, as people: create, rename, delete. |
| `team.members` | The team's leads, admins, owner, as people. Adding an outside person to a team that reaches a restricted project also takes project `manage` there. |

The editing actions `artifact.edit`, `artifact.accept` and `artifact.maintain`, and the `edit` level between comment and publish, are in [13-editing.md](13-editing.md#permissions). Reviewers and outside people stop at comment there too.

### Test matrix

`apps/server/test/permissions.test.ts` generates every combination of:
- caller: owner, admin, member (publisher), member (added with `publish`), member (other), member (added by a token), reviewer, outside (added), outside (added by a token), outside (not added), guest (view link), guest (comment link), guest (revoked link), cliToken (publisher), orgToken (allowed project), orgToken (other project), anonymous, people and tokens holding access through a team or a project at each level, including a token-made team row alone and tied with a person's, reviewers and outside people with project `manage`, and organization tokens over all projects and on a project they made
- visibility: `me`, `org`
- project: open, restricted
- lifecycle: active, archived, deleted
- every action in the table above

A second generated table covers every caller against an open and a restricted project, for the actions about a project. The expected result is computed from a deliberately simple table in the test, not from `can()`. A mismatch fails the test, so a regression shows up as a matrix diff.

## CSRF, hosts and headers

- **CSRF:** non-GET requests carrying a session or guest cookie must have `Origin` ∈ viewer origins, and any non-GET request with a foreign `Origin` is refused, which stops forged sign-ins too. Requests with `Authorization: Bearer …` are exempt, since they carry no cookies and the server ignores cookies for them. Any other `Authorization` header gets no exemption. A `POST` with a cookie is also refused with a content type an HTML form can send, because a form inside a published article would have the viewer's own `Origin`. Forms can only `POST`, so files saved by `PUT` keep any type, `text/plain` included.
- **Host routing:** the viewer port accepts only viewer hosts, except `GET /api/health`; the content port serves `/t/` only on the content host (03).
- **Viewer response headers:**
  - `Content-Security-Policy: default-src 'self'; frame-src <CONTENT_URL>; img-src 'self' data: blob: <bucket origin>; media-src 'self' <bucket origin>; connect-src 'self' <bucket origin>; style-src 'self' 'unsafe-inline'; base-uri 'none'; object-src 'none'; form-action 'self'; frame-ancestors 'none'` (`frame-src` is sent only when `CONTENT_URL` is set)
  - `Strict-Transport-Security: max-age=31536000`
  - `X-Frame-Options: DENY`
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Referrer-Policy: same-origin`
  - `X-Content-Type-Options: nosniff`
  - `Cache-Control: no-store` on any `/api/` answer whose route set none
- **The live preview iframe:** `sandbox="allow-scripts"` (never `allow-same-origin`), `allow="fullscreen"`, `referrerpolicy="no-referrer"`.

## Rate limits (in memory, per process)

| What | Limit |
|---|---|
| Password sign-in | Per account and per IP, above |
| `POST /api/device/start` | 10 per IP per hour |
| `POST /api/device/poll` | 1 per `interval` per code |
| Looking up, approving or denying a device code (`/api/device/:userCode…`) | 30 per signed-in person per 15 minutes |
| `POST /api/s/:token/guest` | 20 per IP per hour |
| `POST /api/auth/passkey/options` | 60 per IP per 15 minutes (each call stores a challenge for 5 minutes) |
| `GET /api/auth/google/start` | 60 per IP per 15 minutes (each call stores a state for 10 minutes) |
| `GET /api/auth/google/callback` | 60 per IP per 15 minutes |

| Comments | 30 per caller per minute |
| Organization logo uploads | 10 per organization per hour |
| Profile picture uploads | 10 per person or guest per hour |
| Data writes | `org.settings.limits.writesPerSecond` (default 10) per caller per artifact |
| Backend requests (`/t/…/api/*`) | `org.settings.limits.backendRequestsPerMinute` (default 120) per caller per artifact |
| `GET /api/oauth/authorize` | 60 per IP per 15 minutes |
| `POST /api/oauth/token`, `/revoke` | 120 per IP per 15 minutes |
| `POST /api/oauth/register` | 20 per IP per hour |
| `POST /api/recover` | 5 per IP per hour |
| `POST /api/setup` | 20 per IP per hour, while in setup mode |
| Search (`GET /api/search`, library search) | 60 per caller per minute. 4 run at once per caller and up to 8 more wait their turn; past that they're refused |
| Publish commits (`POST /api/publish/commit`) | 4 run at once per caller and up to 32 more wait their turn; past that they're refused |
| People search (`GET /api/people/search`) | 60 per person per minute |
| Compare (`GET /api/artifacts/:id/compare`) | 30 per caller per minute, for diffs not yet made |
| Event streams (`GET /api/events`) | 10 open per caller |

Each map holds at most 50,000 keys; past that, expired keys go first and then the oldest tenth, so random addresses can't grow memory without bound or wipe every limit at once. Expired keys also go every 15 minutes whatever the size. Failed sign-ins are kept by a SHA-256 digest of the address, so each takes the same small room, and an address longer than 254 characters is refused before it is counted.

With more than one replica, limits are per replica. That's acceptable for a self-hosted deployment.

## Native board permissions

Boards reuse `artifact.edit`, `artifact.accept`, `artifact.maintain` and the `edit` token scope. Read-only state excludes draft sequence, presence, runs and suggestions. Images require artifact/version authority before a presigned capability is issued; a hash alone grants nothing. Fresh Write presence refuses agent operations; Pair proposes atomic batches, and object holds narrow direct operations to suggestions across replicas. Page grants and active share links count in the audience. [14 Boards](14-boards.md#permissions-audience-and-visibility) owns these board-specific rules.

The viewer allows presigned upload connections only to the configured public S3 bucket origin (including the bucket hostname with virtual-host addressing). This is derived from deployment configuration, not request headers or client-provided URLs; no wildcard upload origins are allowed.

## Librarian foundation

`librarian.manage` and `librarian.logs` allow only recent-auth person sessions whose current role is owner/admin. Both can() and the route recentAuth guard enforce this, including reads. No bearer identity can configure/read keys or inspect administrative logs. Mutation primitives additionally check current org identity, revocation/expiry, explicit token wiki allowlist, current selected wiki, config generation, lease owner/fence/deadline and the deployment ceiling inside the transaction. Content adapters must still call can() and agentPolicy() under their content lock; these primitives do not grant content authority. Ingestion uses existing `project.publish`, selected-wiki membership and owned-inbox checks, not a new `librarian.submit` action. Proposal reads/reviews also use `project.publish` and require a person session plus current visibility of every citation in the bound wiki; tokens are refused. Creation is gated on a transactional article creator.

Librarian provisioning is a recent-auth admin session operation, never a token operation. It creates a dedicated org token with no issued bearer, explicit selected-wiki projectIds and read/comment/edit/publish scopes. Selection changes synchronize this ceiling and increment configuration generation. Every receipt adapter must authorize current resource visibility before replay as well as mutation, inside the fenced transaction. The root receipt helper requires an explicit authorization callback; no prior receipt grants access after revocation.
