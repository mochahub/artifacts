import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  AGENT_JOB,
  ConnectorRegister,
  type ConnectorThread,
  type DeliveryJob,
  DeliveryResult,
  type JobAgent,
} from "@artifacts/schema";
import { Client } from "../src/client.ts";
import { nextConnectorState } from "../src/commands/connect.ts";
import { deliveryHandler, withServerHint } from "../src/t3/deliveries.ts";
import { connectorLoop } from "../src/t3/loop.ts";
import { inventory, type Listing, normalizeThreadStatus } from "../src/t3/projects.ts";
import { T3Error, t3Runner } from "../src/t3/runner.ts";
import { type ConnectorState, readState, saveState } from "../src/t3/state.ts";

const originalFetch = globalThis.fetch;
const originalXdg = process.env.XDG_CONFIG_HOME;
const originalArtifactsUrl = process.env.ARTIFACTS_URL;

type FakeCall = { args: string[]; stdin: string };

let dir: string;
let xdg: string;
let codeDir: string;
let binary: string;

function writeConfig(servers: { url: string; name: string; default?: boolean }[]) {
  const artifactsDir = join(xdg, "artifacts");
  mkdirSync(artifactsDir, { recursive: true });
  writeFileSync(join(artifactsDir, "config.json"), JSON.stringify({ servers }));
}

function writeFakeT3(behaviorPath: string) {
  writeFileSync(
    binary,
    `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync, writeFileSync } = await import("node:fs");
const args = process.argv.slice(2);
const stdin = args.includes("-") ? await Bun.stdin.text() : "";
const callsPath = ${JSON.stringify(join(dir, "calls.jsonl"))};
appendFileSync(callsPath, JSON.stringify({ args, stdin }) + "\\n");

const statePath = ${JSON.stringify(behaviorPath)};
const behavior = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {};
const [group, command, target] = args;

if (group === "project" && command === "add") {
  if (behavior.projectAddError === "exists") {
    console.error("ProjectAlreadyExistsError: project already exists for " + target);
    process.exit(1);
  }
  if (behavior.projectAddError === "offline") {
    console.error("Could not reach T3 daemon");
    process.exit(1);
  }
  behavior.addedProjects = [...new Set([...(behavior.addedProjects ?? []), target])];
  if (behavior.failStartMissingOnce && behavior.missingHandled) {
    behavior.failStartMissingOnce = false;
  }
  writeFileSync(statePath, JSON.stringify(behavior));
  console.log("Added project at " + target);
  process.exit(0);
}

if (group === "thread" && command === "list") {
  const project = args[args.indexOf("--project") + 1];
  if (behavior.listOffline) {
    console.error("Temporarily offline");
    process.exit(1);
  }
  const byProject = behavior.threadsByProject ?? {};
  console.log(JSON.stringify(byProject[project] ?? []));
  process.exit(0);
}

if (group === "thread" && command === "show") {
  console.log(JSON.stringify({ thread: { title: "Session " + target, parentThreadId: null } }));
  process.exit(0);
}

if (group === "thread" && command === "send") {
  if (behavior.sendErrors?.[target] === "missing") {
    console.error("The thread was not found: " + target);
    process.exit(1);
  }
  if (behavior.sendErrors?.[target] === "offline") {
    console.error("Temporarily offline");
    process.exit(1);
  }
  console.log(JSON.stringify({ threadId: target, delivery: behavior.sendDelivery ?? "queued" }));
  process.exit(0);
}

if (group === "thread" && command === "start") {
  if (behavior.startError === "missing_model") {
    const model = args[args.indexOf("--model") + 1];
    console.error("Model " + model + " is not advertised by provider claudeAgent");
    process.exit(1);
  }
  if (behavior.startError === "missing_project") {
    console.error("No T3 Code project matches " + target);
    process.exit(1);
  }
  if (behavior.failStartMissingOnce && !behavior.missingHandled) {
    behavior.missingHandled = true;
    writeFileSync(statePath, JSON.stringify(behavior));
    console.error("No T3 Code project matches " + target);
    process.exit(1);
  }
  const n = (behavior.startedCount ?? 0) + 1;
  behavior.startedCount = n;
  writeFileSync(statePath, JSON.stringify(behavior));
  // Real T3 0.1.18 answers { threadId, projectId, runId } with no link, and ids can hold a colon.
  console.log(JSON.stringify({ threadId: "mcp:session:" + n, projectId: "proj-" + n, runId: "run-" + n }));
  process.exit(0);
}

console.error("Unexpected command: " + args.join(" "));
process.exit(1);
`,
  );
  chmodSync(binary, 0o700);
}

function calls(): FakeCall[] {
  const path = join(dir, "calls.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FakeCall);
}

function makeJob(overrides: Partial<DeliveryJob> = {}): DeliveryJob {
  return {
    id: "job-1",
    kind: "delegate",
    artifact: {
      id: "artifact-1",
      project: "brain",
      slug: "pricing",
      title: "Pricing",
      url: "https://example.test/brain/pricing",
      type: "docs",
    },
    target: null,
    message: 'Do the work on "Pricing".',
    claim: "2026-12-29T12:00:00.000Z",
    start: {
      t3ProjectId: null,
      title: "Pricing",
      agent: {
        provider: AGENT_JOB.provider,
        model: AGENT_JOB.model,
        options: { ...AGENT_JOB.options },
      },
    },
    ...overrides,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "artifacts-t3-jobs-"));
  xdg = join(dir, "xdg");
  codeDir = join(dir, "code");
  mkdirSync(codeDir, { recursive: true });
  writeConfig([{ url: "https://example.test", name: "test", default: true }]);
  process.env.XDG_CONFIG_HOME = xdg;
  delete process.env.ARTIFACTS_URL;
  binary = join(dir, "fake-t3");
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = originalXdg;
  if (originalArtifactsUrl === undefined) delete process.env.ARTIFACTS_URL;
  else process.env.ARTIFACTS_URL = originalArtifactsUrl;
  setSystemTime();
  rmSync(dir, { recursive: true, force: true });
});

test("agent jobs pass exact t3 arguments, create the Artifacts project once, and handle colon thread ids with no link", async () => {
  const behaviorPath = join(dir, "behavior.json");
  writeFileSync(behaviorPath, JSON.stringify({}));
  writeFakeT3(behaviorPath);

  const expectedJobDir = join(xdg, "artifacts", "jobs");
  const stop = new AbortController();
  const state: ConnectorState = {
    server: "https://example.test",
    label: "Test Box",
    environmentId: "machine-id",
    projects: [codeDir],
  };
  const persisted: ConnectorState[] = [];
  const receipts = new Map<string, DeliveryResult>();
  const jobs: DeliveryJob[] = [
    makeJob({ id: "delegate-1", kind: "delegate", message: "Delegate prompt line 1." }),
    makeJob({
      id: "source-1",
      kind: "source",
      message: "Source prompt line 1.",
      start: {
        t3ProjectId: null,
        title: "-Leading dash title",
        agent: {
          provider: AGENT_JOB.provider,
          model: AGENT_JOB.model,
          options: { ...AGENT_JOB.options },
        },
      },
    }),
  ];

  const fetch = async (url: Parameters<typeof originalFetch>[0], init?: RequestInit) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/api/connectors") {
      ConnectorRegister.parse(JSON.parse(String(init?.body)));
      return Response.json({ id: "conn-1" });
    }
    if (parsed.pathname === "/api/connectors/conn-1/deliveries") {
      expect(parsed.search).toBe("?wait=25&jobs=1");
      return Response.json(jobs.splice(0));
    }
    const id = parsed.pathname.split("/").at(-1) ?? "";
    const receipt = DeliveryResult.parse(JSON.parse(String(init?.body)));
    receipts.set(id, receipt);
    if (receipts.size === 2) stop.abort();
    return Response.json({ ok: true });
  };
  globalThis.fetch = Object.assign(fetch, { preconnect: originalFetch.preconnect });

  await connectorLoop({
    client: new Client(state.server, "test-token"),
    run: t3Runner(binary),
    state,
    persist: () => {
      saveState(state);
      persisted.push({ ...state });
    },
    log: () => {},
    signal: stop.signal,
  });

  expect(existsSync(expectedJobDir)).toBe(true);
  expect(state.jobProject).toBe(expectedJobDir);
  expect(readState()?.jobProject).toBe(expectedJobDir);
  expect(persisted.map((s) => s.jobProject)).toEqual([undefined, expectedJobDir]);

  const all = calls();
  const projectAdds = all.filter((c) => c.args[0] === "project" && c.args[1] === "add");
  expect(projectAdds).toEqual([
    { args: ["project", "add", expectedJobDir, "--title", "Artifacts"], stdin: "" },
  ]);

  const starts = all.filter((c) => c.args[0] === "thread" && c.args[1] === "start");
  expect(starts).toEqual([
    {
      args: [
        "thread",
        "start",
        expectedJobDir,
        "-",
        "--title",
        "Pricing",
        "--provider",
        "claudeAgent",
        "--model",
        "claude-opus-5-6",
        "--option",
        "effort=low",
        "--json",
      ],
      stdin: "Delegate prompt line 1.",
    },
    {
      args: [
        "thread",
        "start",
        expectedJobDir,
        "-",
        "--title=-Leading dash title",
        "--provider",
        "claudeAgent",
        "--model",
        "claude-opus-5-6",
        "--option",
        "effort=low",
        "--json",
      ],
      stdin: "Source prompt line 1.",
    },
  ]);

  expect(receipts.get("delegate-1")).toEqual({
    outcome: "sent",
    claim: "2026-12-29T12:00:00.000Z",
    target: { environmentId: "machine-id", threadId: "mcp:session:1" },
    delivery: "started",
    title: "Pricing",
    routedBy: "start",
  });
  expect(receipts.get("source-1")).toEqual({
    outcome: "sent",
    claim: "2026-12-29T12:00:00.000Z",
    target: { environmentId: "machine-id", threadId: "mcp:session:2" },
    delivery: "started",
    title: "-Leading dash title",
    routedBy: "start",
  });
});

test("ProjectAlreadyExistsError from t3 project add is accepted and remembered", async () => {
  const behaviorPath = join(dir, "behavior.json");
  writeFileSync(behaviorPath, JSON.stringify({ projectAddError: "exists" }));
  writeFakeT3(behaviorPath);

  const state: ConnectorState = {
    server: "https://example.test",
    label: "Test Box",
    environmentId: "machine-id",
    projects: [codeDir],
  };
  let saves = 0;
  const handle = deliveryHandler(t3Runner(binary), state, () => {
    saves++;
  });

  const first = await handle(makeJob({ id: "j1" }), [], new Set());
  const second = await handle(makeJob({ id: "j2" }), [], new Set());
  expect(first).toMatchObject({ outcome: "sent", routedBy: "start", target: { threadId: "mcp:session:1" } });
  expect(second).toMatchObject({ outcome: "sent", routedBy: "start", target: { threadId: "mcp:session:2" } });
  expect(saves).toBe(1);
  expect(calls().filter((c) => c.args[0] === "project" && c.args[1] === "add")).toHaveLength(1);

  // A transient t3 project add failure is retryable and does not persist jobProject.
  writeFileSync(behaviorPath, JSON.stringify({ projectAddError: "offline" }));
  const freshState: ConnectorState = {
    server: "https://example.test",
    label: "Test Box",
    environmentId: "machine-id",
    projects: [codeDir],
  };
  let freshSaves = 0;
  const freshHandle = deliveryHandler(t3Runner(binary), freshState, () => {
    freshSaves++;
  });
  const transient = await freshHandle(makeJob({ id: "j-offline" }), [], new Set());
  expect(transient).toMatchObject({ outcome: "failed", retry: true });
  expect(freshState.jobProject).toBeUndefined();
  expect(freshSaves).toBe(0);
});

test("if the Artifacts project was removed from T3, the connector re-adds it and retries once", async () => {
  const behaviorPath = join(dir, "behavior.json");
  writeFileSync(behaviorPath, JSON.stringify({ failStartMissingOnce: true }));
  writeFakeT3(behaviorPath);

  const jobDir = join(xdg, "artifacts", "jobs");
  const state: ConnectorState = {
    server: "https://example.test",
    label: "Test Box",
    environmentId: "machine-id",
    projects: [codeDir],
    jobProject: jobDir,
  };
  const handle = deliveryHandler(t3Runner(binary), state, () => {});
  const result = await handle(makeJob(), [], new Set());
  expect(result).toMatchObject({
    outcome: "sent",
    routedBy: "start",
    target: { environmentId: "machine-id", threadId: "mcp:session:1" },
  });
  expect(calls().map((c) => c.args.slice(0, 3))).toEqual([
    ["thread", "start", jobDir],
    ["project", "add", jobDir],
    ["thread", "start", jobDir],
  ]);

  // If it still fails after the single retry, it stops permanently rather than looping.
  writeFileSync(behaviorPath, JSON.stringify({ startError: "missing_project" }));
  const failed = await handle(makeJob({ id: "j-still-missing" }), [], new Set());
  expect(failed).toMatchObject({ outcome: "failed", retry: false });

  // A delegate/source job with an explicit user project id is refused before any T3 call.
  const callsBeforeExplicit = calls().length;
  const explicitMissing = await handle(
    makeJob({
      id: "j-explicit",
      start: {
        t3ProjectId: "user-project-id",
        title: "Pricing",
        agent: { ...AGENT_JOB, options: { effort: "low" } },
      },
    }),
    [],
    new Set(),
  );
  expect(explicitMissing).toMatchObject({ outcome: "failed", retry: false });
  expect(calls().slice(callsBeforeExplicit)).toEqual([]);
});

test("joined source sessions send with home receipt, fall back to start when gone, and retry on transient errors", async () => {
  const jobDir = join(xdg, "artifacts", "jobs");
  const behaviorPath = join(dir, "behavior.json");
  writeFileSync(
    behaviorPath,
    JSON.stringify({
      threadsByProject: {
        [jobDir]: ["mcp:alive", "mcp:gone", "mcp:offline"].map((threadId) => ({ threadId })),
        [codeDir]: [{ threadId: "mcp:code" }],
      },
      sendErrors: {
        "mcp:gone": "missing",
        "mcp:offline": "offline",
      },
    }),
  );
  writeFakeT3(behaviorPath);

  const state: ConnectorState = {
    server: "https://example.test",
    label: "Test Box",
    environmentId: "machine-id",
    projects: [codeDir],
    jobProject: jobDir,
  };
  const handle = deliveryHandler(t3Runner(binary), state, () => {});

  // 1. Joined session is alive -> t3 thread send, routedBy: "home"
  const joined = await handle(
    makeJob({
      id: "src-join",
      kind: "source",
      target: { environmentId: "machine-id", threadId: "mcp:alive" },
      start: {
        t3ProjectId: null,
        title: "Source",
        agent: { provider: AGENT_JOB.provider, model: AGENT_JOB.model, options: { ...AGENT_JOB.options } },
      },
    }),
    [],
    new Set(),
  );
  expect(joined).toEqual({
    outcome: "sent",
    target: { environmentId: "machine-id", threadId: "mcp:alive" },
    delivery: "queued",
    title: "Session mcp:alive",
    routedBy: "home",
  });
  expect(state.jobProject).toBe(jobDir);
  expect(calls()[0]?.args).toEqual(["thread", "list", "--project", jobDir, "--json"]);

  // 2. Joined session is gone ("The thread was not found") -> falls back to start, routedBy: "start"
  const replaced = await handle(
    makeJob({
      id: "src-gone",
      kind: "source",
      target: { environmentId: "machine-id", threadId: "mcp:gone" },
      start: {
        t3ProjectId: null,
        title: "Source",
        agent: { provider: AGENT_JOB.provider, model: AGENT_JOB.model, options: { ...AGENT_JOB.options } },
      },
    }),
    [],
    new Set(),
  );
  expect(replaced).toEqual({
    outcome: "sent",
    target: { environmentId: "machine-id", threadId: "mcp:session:1" },
    delivery: "started",
    title: "Source",
    routedBy: "start",
  });
  expect(state.jobProject).toBe(join(xdg, "artifacts", "jobs"));

  // 3. Transient error on send -> does NOT start a duplicate session, returns retry: true
  const startsBefore = calls().filter((c) => c.args[1] === "start").length;
  const offline = await handle(
    makeJob({
      id: "src-offline",
      kind: "source",
      target: { environmentId: "machine-id", threadId: "mcp:offline" },
      start: {
        t3ProjectId: null,
        title: "Source",
        agent: { provider: AGENT_JOB.provider, model: AGENT_JOB.model, options: { ...AGENT_JOB.options } },
      },
    }),
    [],
    new Set(),
  );
  expect(offline).toMatchObject({ outcome: "failed", retry: true });
  expect(calls().filter((c) => c.args[1] === "start")).toHaveLength(startsBefore);

  // 4. Wrong environment -> permanent failure, does NOT fall back to start
  const wrongEnv = await handle(
    makeJob({
      id: "src-wrong-env",
      kind: "source",
      target: { environmentId: "other-machine", threadId: "mcp:alive" },
      start: {
        t3ProjectId: null,
        title: "Source",
        agent: { provider: AGENT_JOB.provider, model: AGENT_JOB.model, options: { ...AGENT_JOB.options } },
      },
    }),
    [],
    new Set(),
  );
  expect(wrongEnv).toMatchObject({ outcome: "failed", retry: false });
  expect(calls().filter((c) => c.args[1] === "start")).toHaveLength(startsBefore);

  const codeTarget = { environmentId: "machine-id", threadId: "mcp:code" };
  const fresh = await handle(makeJob({ kind: "source", target: codeTarget }), [], new Set(["mcp:code"]));
  expect(fresh).toMatchObject({ outcome: "sent", routedBy: "start", target: { threadId: "mcp:session:2" } });
  expect(
    calls()
      .filter((c) => c.args[1] === "send")
      .map((c) => c.args[2]),
  ).toEqual(["mcp:alive", "mcp:gone", "mcp:offline"]);
  const delegate = await handle(makeJob({ kind: "delegate", target: codeTarget }), [], new Set());
  expect(delegate).toMatchObject({ outcome: "failed", retry: false });

  writeFileSync(behaviorPath, JSON.stringify({ listOffline: true }));
  const pending = await handle(makeJob({ kind: "source", target: codeTarget }), [], new Set());
  expect(pending).toMatchObject({ outcome: "failed", retry: true });
  expect(calls().at(-1)?.args[1]).toBe("list");
});

test("missing model fails permanently with the contract sentence", async () => {
  const behaviorPath = join(dir, "behavior.json");
  writeFileSync(behaviorPath, JSON.stringify({ startError: "missing_model" }));
  writeFakeT3(behaviorPath);

  const state: ConnectorState = {
    server: "https://example.test",
    label: "Test Box",
    environmentId: "machine-id",
    projects: [codeDir],
  };
  const handle = deliveryHandler(t3Runner(binary), state, () => {});
  const result = await handle(makeJob(), [], new Set());
  expect(result).toEqual({
    outcome: "failed",
    error: "T3 on this machine doesn't offer Claude Opus 5.6.",
    retry: false,
  });
});

test("delegate and source enforce fixed AGENT_JOB and own Artifacts folder before any T3 call, including fallback", async () => {
  const behaviorPath = join(dir, "behavior.json");
  writeFileSync(behaviorPath, JSON.stringify({ sendErrors: { "mcp:gone": "missing" } }));
  writeFakeT3(behaviorPath);

  const state: ConnectorState = {
    server: "https://example.test",
    label: "Test Box",
    environmentId: "machine-id",
    projects: [codeDir],
  };
  const handle = deliveryHandler(t3Runner(binary), state, () => {});

  const validAgent: JobAgent = {
    provider: AGENT_JOB.provider,
    model: AGENT_JOB.model,
    options: { ...AGENT_JOB.options },
  };
  const badStarts: (DeliveryJob["start"] | undefined)[] = [
    undefined,
    // Non-null t3ProjectId (code folder or flag-like)
    { t3ProjectId: codeDir, title: "Pricing", agent: validAgent },
    { t3ProjectId: "user-project-id", title: "Pricing", agent: validAgent },
    { t3ProjectId: "--bad", title: "Pricing", agent: validAgent },
    // Absent agent
    { t3ProjectId: null, title: "Pricing" },
    // Wrong provider or model (benign or flag-like)
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: "codex", model: AGENT_JOB.model, options: { effort: "low" } },
    },
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: "--provider", model: AGENT_JOB.model, options: { effort: "low" } },
    },
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: "claude agent", model: AGENT_JOB.model, options: { effort: "low" } },
    },
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: AGENT_JOB.provider, model: "claude-sonnet-4-6", options: { effort: "low" } },
    },
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: AGENT_JOB.provider, model: "-bad-model", options: { effort: "low" } },
    },
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: AGENT_JOB.provider, model: "claude\n--evil", options: { effort: "low" } },
    },
    // Missing, wrong, extra or flag-like options
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: AGENT_JOB.provider, model: AGENT_JOB.model, options: {} },
    },
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: AGENT_JOB.provider, model: AGENT_JOB.model, options: { effort: "high" } },
    },
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: AGENT_JOB.provider, model: AGENT_JOB.model, options: { effort: "low", extra: "1" } },
    },
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: AGENT_JOB.provider, model: AGENT_JOB.model, options: { mode: "low" } },
    },
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: AGENT_JOB.provider, model: AGENT_JOB.model, options: { "--exec": "low" } },
    },
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: AGENT_JOB.provider, model: AGENT_JOB.model, options: { "a=b": "low" } },
    },
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: AGENT_JOB.provider, model: AGENT_JOB.model, options: { effort: "--evil" } },
    },
    {
      t3ProjectId: null,
      title: "Pricing",
      agent: { provider: AGENT_JOB.provider, model: AGENT_JOB.model, options: { effort: "low\n--evil" } },
    },
  ];

  for (const kind of ["delegate", "source"] as const) {
    for (const start of badStarts) {
      const result = await handle(makeJob({ kind, target: null, start }), [], new Set());
      expect(result).toMatchObject({ outcome: "failed", retry: false });
    }
  }

  // Joined source with a gone target and a malformed fallback start also fails before any T3 call.
  for (const start of badStarts) {
    const result = await handle(
      makeJob({
        kind: "source",
        target: { environmentId: "machine-id", threadId: "mcp:gone" },
        start,
      }),
      [],
      new Set(),
    );
    expect(result).toMatchObject({ outcome: "failed", retry: false });
  }

  expect(state.jobProject).toBeUndefined();
  expect(calls()).toEqual([]);

  // Ordinary Start in T3 (user project, no agent) and comments still work unchanged.
  const ordinaryStart = await handle(
    makeJob({
      id: "ordinary-start",
      kind: "start",
      target: null,
      start: { t3ProjectId: "user-project-id", title: "My draft" },
      message: "Build a draft.",
    }),
    [],
    new Set(),
  );
  expect(ordinaryStart).toMatchObject({
    outcome: "sent",
    delivery: "started",
    routedBy: "start",
    title: "My draft",
  });
  const ordinaryComment = await handle(
    makeJob({
      id: "ordinary-comment",
      kind: "comments",
      target: { environmentId: "machine-id", threadId: "mcp:alive" },
      start: undefined,
      message: "New comment.",
    }),
    [],
    new Set(),
  );
  expect(ordinaryComment).toMatchObject({
    outcome: "sent",
    delivery: "queued",
    routedBy: "home",
    target: { environmentId: "machine-id", threadId: "mcp:alive" },
  });
  expect(calls().map((c) => c.args)).toEqual([
    ["thread", "start", "user-project-id", "-", "--title", "My draft", "--json"],
    ["thread", "send", "mcp:alive", "-", "--json"],
    ["thread", "show", "mcp:alive", "--json", "--messages", "0"],
  ]);
  expect(state.jobProject).toBeUndefined();
});

test("heartbeat normalizes active background work to running, puts job threads first, and keeps the job project out of the picker", async () => {
  expect(normalizeThreadStatus({ status: "completed", pendingBackgroundTasks: [{ id: "1" }] })).toBe(
    "running",
  );
  expect(normalizeThreadStatus({ status: "completed", blockedOnThreadWait: true })).toBe("running");
  expect(
    normalizeThreadStatus({ status: "completed", pendingBackgroundTasks: [], blockedOnThreadWait: false }),
  ).toBe("completed");
  expect(
    normalizeThreadStatus({ status: "failed", pendingBackgroundTasks: [], blockedOnThreadWait: false }),
  ).toBe("failed");
  expect(normalizeThreadStatus({ status: "interrupted" })).toBe("interrupted");

  const jobDir = join(xdg, "artifacts", "jobs");
  mkdirSync(jobDir, { recursive: true });
  const behaviorPath = join(dir, "behavior.json");
  const userThreads = Array.from({ length: 103 }, (_, i) => ({
    threadId: `user-${i}`,
    projectId: "code-proj",
    title: `Code thread ${i}`,
    settled: false,
    status: i === 102 ? "completed" : i === 101 ? "completed" : "idle",
    updatedAt: new Date(Date.UTC(2026, 11, 29, 15, 0, i)).toISOString(),
    parentThreadId: null,
    pendingBackgroundTasks: i === 102 ? [{ id: "bg-user" }] : [],
    blockedOnThreadWait: i === 101,
  }));
  const jobThreads = [
    {
      threadId: "mcp:job-old",
      projectId: "jobs-proj",
      title: "Old job",
      settled: true,
      status: "completed",
      updatedAt: "2026-12-29T10:00:00.000Z",
      parentThreadId: null,
      pendingBackgroundTasks: [],
      blockedOnThreadWait: false,
    },
    {
      threadId: "mcp:job-newest",
      projectId: "jobs-proj",
      title: "Newest job",
      settled: false,
      status: "completed",
      updatedAt: "2026-12-29T10:02:00.000Z",
      parentThreadId: null,
      pendingBackgroundTasks: [{ id: "subagent-1" }],
      blockedOnThreadWait: false,
    },
    {
      threadId: "mcp:job-waiting",
      projectId: "jobs-proj",
      title: "Waiting job",
      settled: false,
      status: "completed",
      updatedAt: "2026-12-29T10:01:00.000Z",
      parentThreadId: null,
      pendingBackgroundTasks: [],
      blockedOnThreadWait: true,
    },
  ];
  writeFileSync(
    behaviorPath,
    JSON.stringify({ threadsByProject: { [codeDir]: userThreads, [jobDir]: jobThreads } }),
  );
  writeFakeT3(behaviorPath);

  // Even if jobDir somehow ended up in state.projects, it stays out of the project picker.
  const listed = await inventory(t3Runner(binary), [codeDir, jobDir], () => {}, jobDir);
  expect(listed.projects.map((p) => p.path)).toEqual([codeDir]);

  const stop = new AbortController();
  let registered: { projects: { id: string; path?: string }[]; threads: ConnectorThread[] } | undefined;
  const fetch = async (url: Parameters<typeof originalFetch>[0], init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/connectors") {
      registered = ConnectorRegister.parse(JSON.parse(String(init?.body)));
      return Response.json({ id: "conn-1" });
    }
    stop.abort();
    return Response.json([]);
  };
  globalThis.fetch = Object.assign(fetch, { preconnect: originalFetch.preconnect });

  await connectorLoop({
    client: new Client("https://example.test", "test-token"),
    run: t3Runner(binary),
    state: {
      server: "https://example.test",
      label: "Test Box",
      environmentId: "machine-id",
      projects: [codeDir, jobDir],
      jobProject: jobDir,
    },
    persist: () => {},
    log: () => {},
    signal: stop.signal,
  });

  expect(registered?.projects).toHaveLength(1);
  expect(registered?.projects[0]?.id).toBe("code-proj");
  expect(registered?.threads).toHaveLength(100);
  // Job threads come first, newest first, despite being hours older than the 103 user threads.
  expect(registered?.threads.slice(0, 5).map((t) => [t.threadId, t.status])).toEqual([
    ["mcp:job-newest", "running"],
    ["mcp:job-waiting", "running"],
    ["mcp:job-old", "completed"],
    ["user-102", "running"],
    ["user-101", "running"],
  ]);
  for (const thread of registered?.threads ?? []) {
    expect(thread).not.toHaveProperty("pendingBackgroundTasks");
    expect(thread).not.toHaveProperty("blockedOnThreadWait");
  }
});

test("months of finished jobs leave room for the person's own threads, and a running job still goes first", async () => {
  const jobDir = join(xdg, "artifacts", "jobs");
  const behaviorPath = join(dir, "behavior.json");
  const listing = (prefix: string, projectId: string, count: number, hour: number) =>
    Array.from({ length: count }, (_, i) => ({
      threadId: `${prefix}-${i}`,
      projectId,
      title: `${prefix} ${i}`,
      settled: false,
      status: "completed",
      updatedAt: new Date(Date.UTC(2026, 11, 29, hour, 0, i)).toISOString(),
      parentThreadId: null,
    }));
  const jobs = listing("job", "jobs-proj", 150, 15).map((thread, i) =>
    i === 0 ? { ...thread, status: "running" } : thread,
  );
  const threadsByProject = { [codeDir]: listing("own", "code-proj", 55, 9), [jobDir]: jobs };
  writeFileSync(behaviorPath, JSON.stringify({ threadsByProject }));
  writeFakeT3(behaviorPath);

  const { threads } = await inventory(t3Runner(binary), [codeDir], () => {}, jobDir);
  const ids = threads.map((thread) => thread.threadId);
  // The oldest job is the one still running.
  expect(ids.slice(0, 3)).toEqual(["job-0", "job-149", "job-148"]);
  expect(ids.slice(0, 40).every((id) => id.startsWith("job-"))).toBe(true);
  expect(ids.slice(40, 95)).toEqual(Array.from({ length: 55 }, (_, i) => `own-${54 - i}`));
  expect(ids.slice(95, 97)).toEqual(["job-110", "job-109"]);
  expect(new Set(ids).size).toBe(205);
});

test("subsequent heartbeats report threads from a job project created during the loop", async () => {
  const jobDir = join(xdg, "artifacts", "jobs");
  const behaviorPath = join(dir, "behavior.json");
  writeFileSync(
    behaviorPath,
    JSON.stringify({
      threadsByProject: {
        [codeDir]: [],
        [jobDir]: [
          {
            threadId: "mcp:session:1",
            projectId: "jobs-proj",
            title: "Pricing",
            settled: true,
            status: "completed",
            updatedAt: "2026-12-29T12:05:00.000Z",
            parentThreadId: null,
          },
        ],
      },
    }),
  );
  writeFakeT3(behaviorPath);

  const stop = new AbortController();
  const heartbeats: { projects: unknown[]; threads: ConnectorThread[] }[] = [];
  let sentJob = false;
  let receiptAccepted = false;
  const fetch = async (url: Parameters<typeof originalFetch>[0], init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/connectors") {
      const body = ConnectorRegister.parse(JSON.parse(String(init?.body)));
      heartbeats.push({ projects: body.projects, threads: body.threads });
      if (receiptAccepted && body.threads.some((t) => t.threadId === "mcp:session:1")) stop.abort();
      return Response.json({ id: "conn-1" });
    }
    if (path === "/api/connectors/conn-1/deliveries") {
      if (!sentJob) {
        sentJob = true;
        return Response.json([makeJob()]);
      }
      await Bun.sleep(20);
      return Response.json([]);
    }
    receiptAccepted = true;
    return Response.json({ ok: true });
  };
  globalThis.fetch = Object.assign(fetch, { preconnect: originalFetch.preconnect });

  await connectorLoop({
    client: new Client("https://example.test", "test-token"),
    run: t3Runner(binary),
    state: {
      server: "https://example.test",
      label: "Test Box",
      environmentId: "machine-id",
      projects: [codeDir],
    },
    persist: () => {},
    log: () => {},
    signal: stop.signal,
    heartbeatMs: 30,
  });

  expect(heartbeats[0]?.threads).toEqual([]);
  expect(heartbeats.at(-1)?.threads).toEqual([
    expect.objectContaining({ threadId: "mcp:session:1", status: "completed" }),
  ]);
  expect(heartbeats.at(-1)?.projects).toHaveLength(1);
});

const thread = (threadId: string, projectId: string, status = "completed") => ({
  threadId,
  projectId,
  title: threadId,
  settled: false,
  status,
  updatedAt: "2026-12-29T12:00:00.000Z",
  parentThreadId: null,
});

test("every heartbeat is whole, but only the job project is listed for each one", async () => {
  const jobDir = join(xdg, "artifacts", "jobs");
  const behaviorPath = join(dir, "behavior.json");
  writeFileSync(
    behaviorPath,
    JSON.stringify({
      threadsByProject: { [codeDir]: [thread("own", "code-proj")], [jobDir]: [thread("job", "jobs-proj")] },
    }),
  );
  writeFakeT3(behaviorPath);

  const stop = new AbortController();
  const heartbeats: { projects: { id: string }[]; threads: ConnectorThread[] }[] = [];
  const fetch = async (url: Parameters<typeof originalFetch>[0], init?: RequestInit) => {
    if (new URL(String(url)).pathname === "/api/connectors") {
      heartbeats.push(ConnectorRegister.parse(JSON.parse(String(init?.body))));
      if (heartbeats.length === 4) stop.abort();
      return Response.json({ id: "conn-1" });
    }
    await Bun.sleep(10);
    return Response.json([]);
  };
  globalThis.fetch = Object.assign(fetch, { preconnect: originalFetch.preconnect });

  await connectorLoop({
    client: new Client("https://example.test", "test-token"),
    run: t3Runner(binary),
    state: {
      server: "https://example.test",
      label: "Test Box",
      environmentId: "machine-id",
      projects: [codeDir],
      jobProject: jobDir,
    },
    persist: () => {},
    log: () => {},
    signal: stop.signal,
    heartbeatMs: 20,
  });

  expect(heartbeats).toHaveLength(4);
  for (const { projects, threads } of heartbeats) {
    expect(projects.map(({ id }) => id)).toEqual(["code-proj"]);
    expect(threads.map(({ threadId }) => threadId)).toEqual(["job", "own"]);
  }
  const listed = calls().map(({ args }) => args[args.indexOf("--project") + 1]);
  expect(listed.filter((path) => path === codeDir)).toHaveLength(1);
  expect(listed.filter((path) => path === jobDir)).toHaveLength(4);
});

test("a listing is used until it's old; one that failed is asked for again at once, and the last one stands", async () => {
  const last = join(dir, "b");
  const paths = [join(dir, "a"), last];
  for (const path of paths) mkdirSync(path);
  const listings = new Map<string, Listing>();
  const asked: string[] = [];
  let answer: Record<string, unknown[] | T3Error> = {};
  const run = async (args: string[]) => {
    const name = basename(args[args.indexOf("--project") + 1] as string);
    asked.push(name);
    const result = answer[name];
    if (result instanceof T3Error) throw result;
    return result;
  };
  const start = Date.UTC(2026, 11, 29, 12);
  /** What the picker would get this many minutes in, and which projects T3 was asked about for it. */
  const at = async (minutes: number) => {
    setSystemTime(new Date(start + minutes * 60_000));
    asked.length = 0;
    const found = await inventory(run, paths, () => {}, undefined, listings, 5 * 60_000);
    return {
      asked: [...asked],
      projects: found.projects.map(({ id }) => id),
      threads: found.threads.map(({ threadId }) => threadId),
      sendable: [...found.projectThreadIds],
    };
  };

  // T3 isn't up yet when the connector starts.
  const offline = new T3Error("t3 thread list failed.", true);
  answer = { a: [thread("a1", "a")], b: offline };
  expect(await at(0)).toEqual({ asked: ["a", "b"], projects: ["a"], threads: ["a1"], sendable: ["a1"] });
  answer = { a: [thread("a1", "a"), thread("a2", "a")], b: [thread("b1", "b")] };
  const both = { projects: ["a", "b"], threads: ["a1", "b1"], sendable: ["a1", "b1"] };
  expect(await at(1)).toEqual({ asked: ["b"], ...both });
  expect(await at(4)).toEqual({ asked: [], ...both });

  // Old now, and T3 is down again: what was known stays, and the next heartbeat tries again.
  answer = { a: offline, b: offline };
  expect(await at(5)).toEqual({ asked: ["a"], ...both });
  answer = { a: [thread("a1", "a"), thread("a2", "a")], b: [thread("b1", "b")] };
  const all = ["a1", "a2", "b1"];
  expect(await at(6)).toEqual({ asked: ["a", "b"], projects: ["a", "b"], threads: all, sendable: all });

  // Removed from T3: gone at once, and not asked about every minute.
  answer = { a: new T3Error("t3 thread list failed.", false, "missing_project"), b: [] };
  expect(await at(11)).toEqual({ asked: ["a", "b"], projects: [last], threads: [], sendable: [] });
  expect(await at(12)).toMatchObject({ asked: [], projects: [last] });
});

test("adds a --server hint line only when the CLI default server differs from the connector server", async () => {
  expect(withServerHint("Do work.", "https://example.test", () => "https://example.test")).toBe("Do work.");
  expect(withServerHint("Do work.", "https://example.test", () => "https://other.test")).toBe(
    "Do work.\n\nPass `--server https://example.test` to each `artifacts` command.",
  );
  expect(withServerHint("Do work.", "https://example.test", () => null)).toBe(
    "Do work.\n\nPass `--server https://example.test` to each `artifacts` command.",
  );

  // Verify end-to-end through deliveryHandler with real throwaway config.json and ARTIFACTS_URL.
  const behaviorPath = join(dir, "behavior.json");
  writeFileSync(behaviorPath, JSON.stringify({}));
  writeFakeT3(behaviorPath);
  writeConfig([{ url: "https://other.test", name: "other", default: true }]);

  const state: ConnectorState = {
    server: "https://example.test",
    label: "Test Box",
    environmentId: "machine-id",
    projects: [codeDir],
    jobProject: join(xdg, "artifacts", "jobs"),
  };
  const handle = deliveryHandler(t3Runner(binary), state, () => {});
  await handle(makeJob({ message: "Run artifacts commands." }), [], new Set());

  process.env.ARTIFACTS_URL = "https://example.test";
  await handle(makeJob({ message: "Run artifacts commands." }), [], new Set());

  const starts = calls().filter((c) => c.args[1] === "start");
  expect(starts[0]?.stdin).toBe(
    "Run artifacts commands.\n\nPass `--server https://example.test` to each `artifacts` command.",
  );
  expect(starts[1]?.stdin).toBe("Run artifacts commands.");
});

test("works cleanly against an older server that ignores jobs=1, omits runsJobs/first, and sends only legacy deliveries", async () => {
  const behaviorPath = join(dir, "behavior.json");
  writeFileSync(
    behaviorPath,
    JSON.stringify({
      threadsByProject: {
        [codeDir]: [
          {
            threadId: "legacy-thread",
            projectId: "code-proj",
            title: "Legacy thread",
            settled: false,
            status: "completed",
            updatedAt: "2026-12-29T12:00:00.000Z",
            parentThreadId: null,
            pendingBackgroundTasks: [{ id: "bg" }],
          },
        ],
      },
    }),
  );
  writeFakeT3(behaviorPath);

  const stop = new AbortController();
  const state: ConnectorState = {
    server: "https://example.test",
    label: "Legacy Box",
    environmentId: "machine-id",
    projects: [codeDir],
  };
  const legacyJobs: DeliveryJob[] = [
    {
      id: "legacy-comment",
      kind: "comments",
      artifact: {
        id: "art-1",
        project: "docs",
        slug: "plan",
        title: "Plan",
        url: "https://example.test/docs/plan",
        type: "docs",
      },
      target: { environmentId: "machine-id", threadId: "legacy-thread" },
      message: "1 new comment on Plan.",
      claim: "2026-12-29T12:00:00.000Z",
    },
    {
      id: "legacy-start",
      kind: "start",
      artifact: {
        id: "art-2",
        project: "docs",
        slug: "draft",
        title: "Draft",
        url: "https://example.test/docs/draft",
        type: "docs",
      },
      target: null,
      start: { t3ProjectId: "code-proj", title: "Draft" },
      message: "Make Draft.",
      claim: "2026-12-29T12:00:00.000Z",
    },
  ];
  const receipts = new Map<string, DeliveryResult>();
  let seenRegister: ConnectorRegister | undefined;

  const fetch = async (url: Parameters<typeof originalFetch>[0], init?: RequestInit) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/api/connectors") {
      seenRegister = ConnectorRegister.parse(JSON.parse(String(init?.body)));
      // Old server response: no runsJobs, no first.
      return Response.json({
        id: "old-conn",
        environmentId: "machine-id",
        label: "Legacy Box",
        platform: process.platform,
        version: "0.0.1",
        projects: seenRegister.projects,
        online: true,
        lastSeenAt: "2026-12-29T12:00:00.000Z",
      });
    }
    if (parsed.pathname === "/api/connectors/old-conn/deliveries") {
      // Old server ignores unknown `jobs=1` query param and returns only comments/start.
      expect(parsed.searchParams.get("wait")).toBe("25");
      expect(parsed.searchParams.get("jobs")).toBe("1");
      return Response.json(legacyJobs.splice(0));
    }
    const id = parsed.pathname.split("/").at(-1) ?? "";
    receipts.set(id, DeliveryResult.parse(JSON.parse(String(init?.body))));
    if (receipts.size === 2) stop.abort();
    return Response.json({ ok: true });
  };
  globalThis.fetch = Object.assign(fetch, { preconnect: originalFetch.preconnect });

  await connectorLoop({
    client: new Client(state.server, "test-token"),
    run: t3Runner(binary),
    state,
    persist: () => {},
    log: () => {},
    signal: stop.signal,
  });

  // Free-text normalized status passes old server's strict schema.
  expect(seenRegister?.threads[0]?.status).toBe("running");
  expect(state.jobProject).toBeUndefined();
  expect(calls().some((c) => c.args[0] === "project")).toBe(false);
  expect(receipts.get("legacy-comment")).toMatchObject({ outcome: "sent", routedBy: "home" });
  expect(receipts.get("legacy-start")).toMatchObject({ outcome: "sent", routedBy: "start" });
  // Legacy start does not pass --provider or --model.
  const startCall = calls().find((c) => c.args[1] === "start");
  expect(startCall?.args).toEqual(["thread", "start", "code-proj", "-", "--title", "Draft", "--json"]);
});

test("connect state preserves jobProject on the same T3 environment and clears it on another", () => {
  const saved: ConnectorState = {
    server: "https://example.test",
    environmentId: "env-1",
    label: "Old",
    projects: ["/a"],
    connectorId: "conn-1",
    routerThreadId: "router-1",
    jobProject: "/cfg/jobs",
  };
  expect(
    nextConnectorState(saved, {
      server: "https://example.test",
      environmentId: "env-1",
      label: "New",
      projects: ["/b"],
    }),
  ).toEqual({
    server: "https://example.test",
    environmentId: "env-1",
    label: "New",
    projects: ["/b"],
    connectorId: "conn-1",
    routerThreadId: "router-1",
    jobProject: "/cfg/jobs",
  });
  expect(
    nextConnectorState(saved, {
      server: "https://other.test",
      environmentId: "env-1",
      label: "New",
      projects: ["/b"],
    }),
  ).toEqual({
    server: "https://other.test",
    environmentId: "env-1",
    label: "New",
    projects: ["/b"],
    connectorId: undefined,
    routerThreadId: "router-1",
    jobProject: "/cfg/jobs",
  });
  expect(
    nextConnectorState(saved, {
      server: "https://example.test",
      environmentId: "env-2",
      label: "New",
      projects: ["/b"],
    }),
  ).toEqual({
    server: "https://example.test",
    environmentId: "env-2",
    label: "New",
    projects: ["/b"],
    connectorId: undefined,
    routerThreadId: undefined,
    jobProject: undefined,
  });
});
