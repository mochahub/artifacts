# 09 · Deploying: images, variables, Railway template, Docker Compose, releases

**Contract document** for environment variables, ports, images and the template. Behaviour comes from SPEC §7.4–7.6.

## Images

| Image | Built from | Contains |
|---|---|---|
| `ghcr.io/<org>/artifacts:<semver>` | `apps/server/Dockerfile` | Bun runtime, the server, the built viewer (`apps/viewer/dist`), Drizzle migrations, sharp |

`apps/server/Dockerfile`, in two stages:
- **build:** `bun install --frozen-lockfile && bun run build`. Then a short script copies `sharp` and `quickjs-emscripten`, with everything they depend on, out of that install into `/runtime/node_modules`. They are loaded at runtime, so they aren't bundled, and they resolve from `bun.lock` like everything else: no `bun add` in the image, so no lockless install.
- **runtime:** `oven/bun:<version>-slim` with `server.js`, the sandbox files, `public/` (the viewer), `drizzle/` and that `node_modules`. A `RUN` imports both packages, so a build without sharp's native part fails. It runs as the image's `bun` user; everything under `/app` stays owned by root, and the server writes nothing to disk, so the root filesystem can be read-only (Compose does that, with a tmpfs `/tmp`).

Both base images are pinned by tag and digest. Keep the tag equal to `.bun-version` and the `packageManager` field; Dependabot's `docker` ecosystem bumps the digest, and whoever merges a Bun bump changes all three. `EXPOSE` lists 8080 and 8081. 8082 (`INTERNAL_PORT`, protected by `OPS_SECRET`) is for operators: Compose doesn't publish it, and on Railway nothing gives it a domain. The health check is `GET /api/health` every 30s, with a 30s start period.

Pin exact Bun and `quickjs-emscripten` versions in the repo (`.bun-version`, the lockfile). Images are multi-arch (amd64, arm64).

## Boot sequence (app)

1. **Read and validate the environment** (below). Exit with a clear message on errors:
   - a bad URL
   - the content host equal to a viewer host
   - the content host sharing a registrable domain with a viewer host (a warning, not an error)
2. **Migrate:** run Drizzle migrations under `pg_advisory_lock`, so only one replica migrates.
3. **First boot only:** if `org` is absent, enter setup mode. (The VAPID keys are made the first time push needs them, not here: there's no `org` row to hold them yet.) If `org` exists, exit if `CONTENT_URL`'s host is the home domain.
4. **Bucket:** `HeadBucket`, and create the bucket only on a 404 (Compose). Any other failure logs a warning and boot continues, so a key that can't call `HeadBucket` doesn't stop the app.
5. **Listen** on the three ports (03).
6. **Start jobs** (05 clean-up, usage recount, log expiry) on timers, guarded by advisory locks.

## Environment variables

**App service (`artifacts`):**

| Variable | Required | Example | Notes |
|---|---|---|---|
| `DATABASE_URL` | yes | `postgres://…` | Railway: `${{Postgres.DATABASE_URL}}` |
| `S3_ENDPOINT` | yes | `https://…` | Railway bucket endpoint; SeaweedFS `http://seaweedfs:8333` |
| `S3_REGION` | yes | `auto` | |
| `S3_BUCKET` | yes | `artifacts-…` | |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | yes | | Railway bucket credentials (variable names on the bucket: spike S1) |
| `S3_FORCE_PATH_STYLE` | no | `true` | Default `true` |
| `S3_PUBLIC_ENDPOINT` | no | | If presigned URLs must use a different host than the app uses (SeaweedFS behind a proxy) |
| `PUBLIC_URL` | yes | `https://artifacts-production.up.railway.app` | Domain used in copied links |
| `MORE_URLS` | no | `https://art.zahin.ca` | Comma-separated extra viewer origins |
| `CONTENT_URL` | yes, for Live previews | `https://artifacts-content-production.up.railway.app` | The Live previews origin. On Railway no variable holds the second generated domain (`RAILWAY_PUBLIC_DOMAIN` is only the first; spike S1), so `artifacts setup` reads it with `railway domain list --json` and sets it with `railway variable set` before claiming. The server starts without it: Live previews are off and `GET /api/meta` reports `contentUrl: null` until it's set. Setup mode still means only "no `org` row" (04). |
| `SETUP_TOKEN` | yes | 32+ random chars | Template variable function; not sealed (SPEC §7.4) |
| `SESSION_SECRET` | yes | 64 random chars | Keys for content tokens (HKDF, info `"content"`) and for the stored copy of each main share link (info `"share-link"`). Caller pseudonyms use `org.pseudonym_key` instead (02). |
| `OPS_SECRET` | yes | 64 random chars | For `/internal/jobs/*` |
| `PORT`, `CONTENT_PORT`, `INTERNAL_PORT` | no | 8080, 8081, 8082 | Must differ (boot refuses otherwise). A viewer URL that is plain http away from localhost, or an `OPS_SECRET` reused as another secret, is logged as a warning. |
| `LOG_LEVEL` | no | `info` | JSON logs to stdout |
| `GITHUB_RELEASES_REPO` | no | `mochahub/artifacts` | For the "new version available" notice in Settings. `none` turns it off. A private repo: no notice. |


**Rotating `SESSION_SECRET`** invalidates open content tokens (short-lived) and publishes under way. It signs nobody out. Main share links made before it keep working, but the Share sheet can't show them again until someone presses Reset. After a suspected leak, rotate it and also reset or remove the share links: with the old secret and a copy of the database, someone could read them. `org.pseudonym_key`, in Postgres, is never rotated, because `me` data is keyed by pseudonym.

**Google sign-in** is optional, and needs no environment variables: the client is set during `artifacts setup` or in Settings, and stored in `org` (02). There's one redirect URI per viewer origin, including the home domain, because session cookies are host-only and Google matches exactly, with no wildcards: `<origin>/api/auth/google/callback`. Settings lists them. `artifacts domain add` prints the new one when Google is on: until it's added to the client, sign-in on that domain fails with a redirect mismatch. Live previews never get one. Google requires a public suffix and refuses raw IP addresses, with an exception for localhost, so a LAN address won't work.

To make the client, in the [Google Cloud console](https://console.cloud.google.com/):

1. Make a project for Artifacts, so the consent screen doesn't borrow another product's name.
2. In Google Auth Platform, set the app name and the contact emails. Choose **External**, unless the project belongs to a Google Workspace organization and only its members will sign in. Internal needs that organization, and refuses everyone else with `org_internal`.
3. Under Audience, publish the app. It needs no verification: `openid`, `email` and `profile` aren't sensitive scopes. Only showing a name and logo on the consent screen needs Google's lighter brand verification.
4. Under Branding, add each host's authorized domain. For your own domain that's the registered one, such as `example.com`. `up.railway.app` and `ts.net` are on the public suffix list, so there it's your whole Railway host, or `<tailnet>.ts.net`.
5. Under Clients, make a **Web application** client, and paste each URI from Settings under **Authorized redirect URIs**, not JavaScript origins. Copy the secret now: Google shows it once.
6. In Settings, Sign-in, save the client, press Test, and turn it on. Google says client changes can take from 5 minutes to a few hours, so an early `redirect_uri_mismatch` may only mean waiting.

A client with no activity for six months is deleted by Google, after a warning by email. When a sign-in fails after Google's own page, the server log names Google's reason.

## Railway template (`deploy/railway/`)


| Service | Source | Domains | Variables | Settings |
|---|---|---|---|---|
| `artifacts` | Image `ghcr.io/<org>/artifacts:<v>` (pinned) | Two generated domains: port 8080 (viewer), port 8081 (content) | As above, wired with `${{…}}` references; `SETUP_TOKEN = ${{secret(48)}}`, `SESSION_SECRET = ${{secret(64)}}`, `OPS_SECRET = ${{secret(64)}}` | Health check `/api/health`; Serverless **off** |
| `Postgres` | Railway Postgres | none | | |
| `bucket` | Railway Storage Bucket | none | | |

**Unverified until spike S1** (template features to confirm in Railway's template editor):
- two generated domains on one service via target ports
- referencing the bucket's credentials as variables
- a template variable function for secrets on the image service
- that `railway deploy --template` provisions a template that includes a bucket into an existing project

`deploy/railway/README.md` records the template code, how to publish it (`railway templates publish`), and how to update it for a release (bump the image tag).

## Docker Compose (`deploy/compose/`)

`docker-compose.yml`: `artifacts`, `postgres:17`, `chrislusf/seaweedfs:4.50` (pinned; `weed server -s3`, plus explicit `-master.volumeSizeLimitMB` and `-volume.max`, because weed otherwise derives the volume count from free disk and a small disk gets none; the app creates its bucket at boot if missing). `artifacts setup --docker` writes it, embedded in the CLI, with `.env` (mode 0600), the only file that holds secrets. Run it from the folder it was written to; `deploy/compose/README.md` is the checklist for a real deployment.

SeaweedFS gets its key pair from `.env` as `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, which weed turns into an admin identity. There is no `s3.json` in a new deployment (older ones keep theirs and keep working). Without those variables weed's S3 is open to anyone, so Compose uses `${…:?}` to refuse to start without them.

Hardening on every service: `no-new-privileges`, `cap_drop: ALL` (Postgres and SeaweedFS add back what their entrypoints need to own their data folders and drop to their own user), a read-only root filesystem with tmpfs where the image writes, memory, CPU and pid limits, and `json-file` logs capped at 3 × 10 MB. SeaweedFS has `init: true`: as PID 1 weed ignores SIGTERM, so a stop took ten seconds and ended in SIGKILL.

Ports, all published on `BIND_ADDRESS` (default `127.0.0.1`, written to `.env`), for a reverse proxy on the same machine:
- `VIEWER_PORT` (8080): the viewer
- `LIVE_PORT` (8081): content
- `S3_PORT` (8333): the bucket, because presigned URLs go straight to it (`S3_PUBLIC_ENDPOINT`). On a remote machine, change `S3_PUBLIC_ENDPOINT` in `.env` to the proxy's address for it.

Not published: Postgres, and the app's 8082. To reach the ports from another machine without a proxy, set `BIND_ADDRESS=0.0.0.0` (over plain HTTP, passkeys won't work).

Compose reads `ARTIFACTS_IMAGE`, `BIND_ADDRESS`, `VIEWER_PORT`, `LIVE_PORT`, `S3_PORT`, `POSTGRES_PASSWORD` and `MORE_URLS` from `.env` on top of the app variables above.

Put a reverse proxy (Caddy example in the README) in front for HTTPS. Passkeys and `Secure` cookies need HTTPS, except on `localhost`.

`docker-compose.dev.yml` and `docker-compose.test.yml` are for development and CI only: fixed, public credentials, ports bound to `127.0.0.1`, and in the test stack throwaway tmpfs storage.

## Releases (`.github/workflows/`)

1. **`ci.yml`, on every push, on a Blacksmith runner (`blacksmith-4vcpu-ubuntu-2404`):**
   - `bun install`, typecheck, Biome lint
   - unit tests
   - API tests against Postgres and SeaweedFS, started from `docker-compose.test.yml` (SeaweedFS needs a command and a mounted key file, which `services:` can't give it)
   - viewer size budget
   - Playwright WebKit e2e at iPhone size
2. **`release.yml`, by itself after green CI on `main`, or by hand for a minor or major:**
   - skip if only docs or workflows changed since the last release (automatic runs only)
   - next version from the latest tag, stamped at build time; nothing is committed
   - build CLI binaries for 5 targets, with SHA-256 sums
   - run `artifacts setup --docker` with the new binary against the new image
   - build and push the image (multi-arch) to GHCR
   - create the GitHub Release and its tag, with `install.sh`
   - publish `@artifacts/cli` to npm if the repo has an `NPM_TOKEN` secret

   A push to any other branch that changes the workflow runs it all without publishing.
3. **Manual:** bump the template's image tags and republish the template. `artifacts upgrade --server` already works without it; the template only matters for new deploys.

Semver; the server declares `minCliVersion`. Breaking API changes bump the minor version while below 1.0, the major after.

## Operations

- **Logs:** JSON lines (`level`, `msg`, `requestId`, `route`, `ms`, `status`). Railway shows them.
- **Backups:** Railway Postgres backups depend on the plan. **Unverified:** check what Hobby includes, and document a `pg_dump` cron in the README for Docker. Bucket objects are content-addressed and immutable (data excepted), so a bucket copy is a backup.
- **Upgrades:** `artifacts upgrade --server` (07). Migrations only add (02), so rolling back one version works.

## Librarian foundation

`LIBRARIAN_ALLOWED` is a strict true/false flag defaulting to false, independently of persisted enabled. `LIBRARIAN_KEK_ID` selects the active version in `LIBRARIAN_KEK_RING`, a secret JSON object mapping version ids to base64-encoded 32-byte KEKs. Both are optional while OFF; absent/invalid/mismatched key material blocks key storage/decryption. Never derive these keys from SESSION_SECRET. Supply the ring through the deployment secret manager with separate audit/access control, never DB/backups or public config. No actual key value is prescribed here.

Retain old KEKs through backup recovery. Re-encrypt envelopes with rotateEnvelope and verify before transactionally persisting; operational bulk rotation tooling is not shipped yet. Restore matching DB/keyring to an OFF deployment and test synthetic decryption before explicit re-enable. Revoke replaced provider credentials separately at the provider. No hosted enablement or provider request is part of this slice. The one-minute librarian recovery timer uses its own per-org locks, outside the daily jobs transaction; the internal OPS job is recovery-only.

Librarian's official SDK is pinned to `@anthropic-ai/sdk` 1.6.0. Construction uses an explicit injected key, fixed Anthropic endpoint, zero SDK retries, explicit empty auth-token and null webhook key. Deployments with `ANTHROPIC_CUSTOM_HEADERS` set are refused by the adapter because the SDK otherwise merges ambient headers. No SDK construction or network is needed in private runner mocks. The production scheduler remains recovery-only: do not wire the provider factory until transactional content adapters, sandbox extraction and mock integration gates pass. Synthetic bulk KEK rotation is available through the trusted `rotateAllProviderEnvelopes(deps)` service; retain previous keys through backup expiry.

Optional `LIBRARIAN_EXTRACTOR_ENDPOINT` is the fixed HTTPS origin of a separately deployed authenticated extractor executor. `LIBRARIAN_EXTRACTOR_KEY` is its base64-encoded 32-byte shared authentication key, supplied by the deployment secret manager. Neither enables Librarian. Missing or invalid configuration fails queued extraction before any provider construction. The public server never starts Docker or mounts its socket; provisioning the private executor and egress/access policy remains a deployment requirement. Private tests inject a sandbox callback and synthetic keys only.
