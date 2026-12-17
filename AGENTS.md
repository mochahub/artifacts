# Agent instructions

## Shipping is the default

Every fix or change ends merged to `main`. Do not stop at an uncommitted change and ask whether to ship it.

1. Branch from a fresh `origin/main` (`git fetch` first; a local `main` goes stale).
2. Commit with Conventional Commits, and push.
3. Open a pull request and queue it for merge with auto-merge on. `main` has a merge queue that requires the
   `check` and `render` jobs, so a direct push to `main` is refused.
4. Report the change as shipped, with the PR link.

Merging releases: green CI on `main` publishes a patch, unless only docs, Markdown or `.github` changed. Several
related changes can go on one branch to make one release.

## Before pushing

- `bunx biome check <files>` and `bunx tsc -b` pass. Judge Biome by its exit code.
- Run the tests for what you touched: `bun test <files>` with the test stack up, or `bun run test --fast` for
  everything but the WebKit render tests.
- Never publish local filesystem paths or usernames in committed files.
