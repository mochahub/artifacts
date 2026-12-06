// Set the ports before importing the shared E2E stack settings.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = join(import.meta.dirname, "../..");
const temp = mkdtempSync(join(tmpdir(), "artifacts-shots-"));
const setupToken = randomBytes(32).toString("hex");
const project = `artifacts-shots-${process.pid}`;

process.env.E2E_PORT = "28180";
process.env.E2E_HOST = "localhost";
process.env.E2E_DATABASE_URL = "postgres://artifacts:artifacts@127.0.0.1:56540/artifacts_test";
process.env.E2E_S3_ENDPOINT = "http://127.0.0.1:18540";

const { BASE_URL, CONTENT_URL, DATABASE_URL, PORTS, S3_ENDPOINT } = await import(
  "../../apps/viewer/e2e/stack.ts"
);
const composeFile = join(temp, "compose.yml");
const compose = ["docker", "compose", "-p", project, "-f", composeFile];
const run = async (args: string[]) => {
  const child = Bun.spawn(args, { cwd: repo, stdout: "inherit", stderr: "inherit" });
  if ((await child.exited) !== 0) throw new Error(`${args.join(" ")} failed`);
};

let server: ReturnType<typeof Bun.spawn> | undefined;
let composeStarted = false;
let cleanup: Promise<void> | undefined;
function stop() {
  cleanup ??= (async () => {
    if (server?.exitCode === null) {
      server.kill("SIGTERM");
      await server.exited;
    }
    try {
      if (composeStarted) await run([...compose, "down", "-v"]);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  })();
  return cleanup;
}

for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  process.once(signal, () => {
    void stop().finally(() => process.exit(code));
  });
}

try {
  await run(["magick", "-version"]);
  await run(["bun", "run", "--filter", "@artifacts/viewer", "build"]);
  const source = await Bun.file(join(repo, "deploy/compose/docker-compose.test.yml")).text();
  await Bun.write(
    composeFile,
    source
      .replace("name: artifacts-test", `name: ${project}`)
      .replace(":55432:5432", ":56540:5432")
      .replace(":18333:8333", ":18540:8333")
      .replace(
        "./seaweedfs/s3.dev.json:/etc/seaweedfs/s3.json:ro",
        `${join(repo, "deploy/compose/seaweedfs/s3.dev.json")}:/etc/seaweedfs/s3.json:ro`,
      ),
  );
  composeStarted = true;
  await run([...compose, "up", "-d", "--wait"]);
  server = Bun.spawn(["bun", join(import.meta.dirname, "server.ts")], {
    cwd: temp,
    env: {
      PATH: process.env.PATH,
      DATABASE_URL,
      S3_ENDPOINT,
      S3_REGION: "auto",
      S3_BUCKET: "artifacts-shots",
      S3_ACCESS_KEY_ID: "devaccesskey",
      S3_SECRET_ACCESS_KEY: "devsecretkey",
      PUBLIC_URL: BASE_URL,
      CONTENT_URL,
      SETUP_TOKEN: setupToken,
      SESSION_SECRET: randomBytes(32).toString("hex"),
      OPS_SECRET: randomBytes(32).toString("hex"),
      PORT: String(PORTS.app),
      CONTENT_PORT: String(PORTS.content),
      INTERNAL_PORT: String(PORTS.internal),
      LOG_LEVEL: "warn",
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  for (let attempt = 0; ; attempt++) {
    if (server.exitCode !== null || attempt === 150) throw new Error("Private capture server did not start");
    const response = await fetch(`${BASE_URL}/api/health`, { signal: AbortSignal.timeout(1000) }).catch(
      () => null,
    );
    if (response?.ok) break;
    await Bun.sleep(200);
  }
  const { capture } = await import("../../apps/viewer/e2e/readme-shots/capture.ts");
  await capture(repo, temp, setupToken);
} finally {
  await stop();
}
