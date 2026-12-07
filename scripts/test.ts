// `bun run test`: starts the test stack, then runs every unit, data-model and API test.
// `--fast` leaves out the files that render in WebKit, so it needs no browser's system libraries: CI runs it on
// every push. `--render` runs only those files: CI runs them on main, before a release.
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { ensureHelper } from "../packages/cli/src/render/install.ts";

/** Every test file that launches WebKit. A new one fails `--fast` in CI, which has no browser libraries: add it here. */
const RENDER = [
  "packages/cli/test/board.e2e.test.ts",
  "packages/cli/test/brand.e2e.test.ts",
  "packages/cli/test/connector.e2e.test.ts",
  "packages/cli/test/covers.e2e.test.ts",
  "packages/cli/test/dev.e2e.test.ts",
  "packages/cli/test/library.e2e.test.ts",
  "packages/cli/test/loop.e2e.test.ts",
  "packages/cli/test/page.e2e.test.ts",
  "packages/cli/test/publish.e2e.test.ts",
  "packages/cli/test/render-security.test.ts",
  "packages/cli/test/teams.e2e.test.ts",
  "packages/cli/test/templates.e2e.test.ts",
];

const mode = process.argv[2] === "--fast" || process.argv[2] === "--render" ? process.argv[2] : undefined;
const filters = process.argv.slice(mode ? 3 : 2);
const files =
  mode === "--fast"
    ? ["apps", "packages", ...RENDER.map((file) => `--path-ignore-patterns=${file}`)]
    : mode === "--render"
      ? RENDER.map((file) => `./${file}`)
      : ["apps", "packages"];

const compose = ["docker", "compose", "-f", "deploy/compose/docker-compose.test.yml"];

// Recreated each run: every bucket a test makes takes SeaweedFS volumes, and they run out after about 14 runs. CI
// starts a fresh one itself, early, so it boots while the rest installs.
const up = Bun.spawnSync(
  [...compose, "up", "-d", "--wait", ...(process.env.CI ? [] : ["--force-recreate"])],
  {
    stdout: "ignore",
    stderr: "inherit",
  },
);
if (!up.success) process.exit(up.exitCode ?? 1);

// Once, before the workers: the CLI tests share this folder, and they'd each try to install into it. Even `--fast`
// needs it, for sharp and the backend sandbox.
process.env.ARTIFACTS_HELPER_DIR = join(tmpdir(), "artifacts-test-helper");
ensureHelper({ say: console.log } as unknown as Parameters<typeof ensureHelper>[0]);

const hits = `${tmpdir()}/artifacts-route-hits-${process.pid}`;
await Bun.write(hits, "");
// Three in four cores: Postgres, S3 and each file's own servers use the rest. The timings start the slowest files
// first; refresh them with `bun run test --update-timings` after adding a slow file.
const workers = Math.max(4, Math.floor((availableParallelism() * 3) / 4));
const tests = Bun.spawnSync(
  [
    "bun",
    "test",
    `--parallel=${workers}`,
    "--timings=.bun-test-timings.json",
    "--timeout=30000",
    ...files,
    ...filters,
  ],
  {
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, ARTIFACTS_ROUTE_HITS: hits, ARTIFACTS_TEST_PARALLEL: "1" },
  },
);
if (!tests.success) process.exit(tests.exitCode ?? 1);

// Only on a run of everything, or of everything but rendering: a filtered run reaches some routes on purpose.
if (filters.length === 0 && mode !== "--render") {
  const coverage = Bun.spawnSync(["bun", "scripts/route-coverage.ts", hits], {
    stdout: "inherit",
    stderr: "inherit",
  });
  process.exit(coverage.exitCode ?? 1);
}
