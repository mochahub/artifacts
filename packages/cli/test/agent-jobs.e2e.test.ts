import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentJob,
  type Connector,
  DocState,
  MINUTE_MS,
  PageRead,
  type SourceAdded,
  WikiSpace,
} from "@artifacts/schema";
import { eq } from "drizzle-orm";
import { deliveries } from "../../../apps/server/src/db/schema.ts";
import { dispatch } from "../../../apps/server/src/deliveries/dispatcher.ts";
import { json, OWNER, signIn, type TestServer } from "../../../apps/server/test/helpers.ts";
import { artifactAt, cliJson, fakeBin, hostedServer, sandbox, start } from "./sandbox.ts";

let t: TestServer;
let cookie: string;
let token: string;
let home: string;
let env: Record<string, string>;
let connector: ReturnType<typeof start>;

function connect() {
  connector = start(["connect", "t3", "--foreground", "--label", "Desk", "--project", home], env, home);
  connector.stdin.end();
}

async function stopConnector() {
  // A foreground connector can be waiting in a 25-second poll.
  if (connector.exitCode === null) connector.kill("SIGKILL");
  await connector.exited;
}

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean) {
  const deadline = performance.now() + 10_000;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    if (connector.exitCode !== null) throw new Error(await new Response(connector.stderr).text());
    if (performance.now() > deadline)
      throw new Error(`Still waiting. Last response: ${JSON.stringify(value)}`);
    await Bun.sleep(50);
  }
}

beforeEach(async () => {
  const server = await hostedServer();
  ({ t, token } = server);
  cookie = await signIn(t, OWNER.email, OWNER.password);
  const box = sandbox();
  home = box.home;
  const config = join(home, ".config", "artifacts");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "credentials.json"), JSON.stringify({ [server.url]: token }), { mode: 0o600 });
  mkdirSync(join(home, "userdata"));
  writeFileSync(join(home, "userdata", "environment-id"), "test-environment");
  // Only T3 is substituted. Its own project is empty until a job starts a thread.
  const bin = fakeBin(
    join(home, "bin"),
    "t3",
    `
case "$1 $2" in
  "project add") echo "Added project." ;;
  "thread start")
    printf '%s' "$3" > "$HOME/project"
    printf '%s\\n' "$@" >> "$HOME/started"
    cat > "$HOME/message"
    echo '{"threadId":"mcp:job","projectId":"jobs","runId":"turn"}' ;;
  "thread list")
    if test -f "$HOME/project" && test "$4" = "$(cat "$HOME/project")"; then
      echo '[{"threadId":"mcp:job","projectId":"jobs","title":"File","status":"completed","settled":true,"updatedAt":"2026-01-01T00:00:00Z"}]'
    else echo '[]'; fi ;;
  *) exit 1 ;;
esac`,
  );
  env = { ...box.env, ARTIFACTS_URL: server.url, T3CODE_HOME: home, T3CODE_CLI_PATH: join(bin, "t3") };
  await cliJson(["wiki", "create", "notes", "--only-me"], env, home);
  connect();
  await until(
    async () => json<Connector[]>(await t.api("/api/connectors", { cookie })),
    (machines) => machines.some((m) => m.runsJobs),
  );
});

afterEach(async () => {
  if (connector) await stopConnector();
  await t.stop();
  rmSync(home, { recursive: true, force: true });
});

function jobMessage() {
  const args = readFileSync(join(home, "started"), "utf8").trimEnd().split("\n");
  expect(args).toEqual([
    "thread",
    "start",
    join(home, ".config", "artifacts", "jobs"),
    "-",
    "--title",
    expect.any(String),
    "--provider",
    "claudeAgent",
    "--model",
    "claude-opus-5-6",
    "--option",
    "effort=low",
    "--json",
  ]);
  return readFileSync(join(home, "message"), "utf8");
}

test("a browser Delegate reaches T3, and the CLI finishes the run it received", async () => {
  const path = join(home, "plan.md");
  writeFileSync(path, "# Plan\n\nWe ship in March.\n");
  const target = "notes/plan";
  await cliJson(
    ["page", "create", target, "--title", "Plan", "--summary", "Dates", "--file", path],
    env,
    home,
  );
  const { id } = await artifactAt(t, token, target);
  const goal = "Move the date to April.";
  const response = await t.api(`/api/artifacts/${id}/jobs`, {
    method: "POST",
    cookie,
    json: { kind: "delegate", goal },
  });
  expect(response.status).toBe(201);
  const job = AgentJob.parse(await response.json());
  // The test server leaves the periodic dispatch tick to the test.
  await dispatch(t.server.deps);
  const doc = async () => DocState.parse(await (await t.api(`/api/artifacts/${id}/doc`, { cookie })).json());
  const working = await until(doc, (page) => page.job?.state === "working");
  const message = jobMessage();
  const run = message.match(/--run ([\da-f-]{36})/)?.[1];
  if (!run) throw new Error("No run in the T3 message");
  expect(message).toContain(goal);
  expect(working.job).toMatchObject({ id: job.id, run, machine: "Desk" });
  expect(working.runs.map((r) => r.id)).toEqual([run]);
  const read = async () => PageRead.parse(await cliJson(["page", "read", target], env, home));
  const block = (await read()).blocks.find((b) => b.markdown.includes("March"));
  if (!block) throw new Error("Missing date");
  writeFileSync(path, "We ship in April.\n");
  await cliJson(
    ["page", "edit", target, "--replace", block.id, "--base", block.base, "--file", path, "--run", run],
    env,
    home,
  );
  const finished = await cliJson(
    ["page", "delegate", target, "--finish", run, "--message", "Moved the date."],
    env,
    home,
  );
  expect(finished).toMatchObject({ id: run, status: "finished", version: 2 });
  // A successful job clears from the editor and leaves the new version on the page.
  expect(await doc()).toMatchObject({ job: null, runs: [], version: 2 });
  expect((await read()).blocks.some((b) => b.markdown.includes("April"))).toBe(true);
  const [receipt] = await t.server.db.select().from(deliveries).where(eq(deliveries.id, job.id));
  expect(receipt).toMatchObject({ status: "sent", outcome: "done", target: { threadId: "mcp:job" } });
});

test("a link posted in the browser is done in the wiki after T3's next heartbeat", async () => {
  const body = new FormData();
  const id = crypto.randomUUID();
  const url = "https://example.org/report";
  body.set("source", JSON.stringify({ id, kind: "link", title: "Annual report", url }));
  const response = await t.api("/api/wikis/notes/sources", {
    method: "POST",
    cookie,
    headers: { "X-Artifacts-Request": "1" },
    body,
  });
  expect(response.status).toBe(201);
  const added = await json<SourceAdded>(response);
  expect(added.job.id).toBe(id);
  await dispatch(t.server.deps);
  const source = async () => {
    const space = WikiSpace.parse(await (await t.api("/api/wikis/notes", { cookie })).json());
    return space.sources.find((s) => s.slug === added.slug);
  };
  const working = await until(source, (s) => s?.job?.state === "working");
  expect(working?.job).toMatchObject({ id, machine: "Desk" });
  const target = `notes/${added.slug}`;
  const message = jobMessage();
  expect(message).toContain(target);
  expect(message).not.toContain(url);
  const original = PageRead.parse(await cliJson(["page", "read", target], env, home));
  expect(original).toMatchObject({ origin: url, role: "source", sourceUntrusted: true });
  const path = join(home, "summary.md");
  writeFileSync(path, "The annual report covers the year through March.\n");
  await cliJson(
    ["page", "edit", target, "--insert-after", "start", "--file", path, "--checkpoint"],
    env,
    home,
  );
  // Restarting sends a real heartbeat immediately, using the saved connector project.
  await stopConnector();
  t.clock.advance(3 * MINUTE_MS);
  connect();
  const done = await until(source, (s) => s?.job?.state === "done");
  expect(done).toMatchObject({ origin: url, version: 2, untrusted: true });
  expect(done?.job).toMatchObject({ id, kind: "source", state: "done" });
});
