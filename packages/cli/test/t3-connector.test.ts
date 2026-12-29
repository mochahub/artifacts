import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConnectorThread, DeliveryJob } from "@artifacts/schema";
import { Client } from "../src/client.ts";
import { toolCommand } from "../src/commands/mcp.ts";
import { deliveryHandler } from "../src/t3/deliveries.ts";
import { connectorLoop } from "../src/t3/loop.ts";
import { detectOrigin } from "../src/t3/origin.ts";
import { findT3, t3Runner } from "../src/t3/runner.ts";
import { launchAgent, systemdUnit } from "../src/t3/service.ts";
import type { ConnectorState } from "../src/t3/state.ts";

const originalFetch = globalThis.fetch;
const originalXdg = process.env.XDG_CONFIG_HOME;
const originalArtifactsUrl = process.env.ARTIFACTS_URL;
let dir: string;
let binary: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "artifacts-t3-test-"));
  const xdg = join(dir, "config");
  mkdirSync(join(xdg, "artifacts"), { recursive: true });
  writeFileSync(
    join(xdg, "artifacts", "config.json"),
    JSON.stringify({ servers: [{ url: "https://example.test", name: "test", default: true }] }),
  );
  process.env.XDG_CONFIG_HOME = xdg;
  delete process.env.ARTIFACTS_URL;
  binary = join(dir, "fake-t3");
  env = { T3CODE_CLI_PATH: binary, T3CODE_HOME: dir, CODEX_THREAD_ID: "codex", T3CODE_THREAD_ID: "child" };
  mkdirSync(join(dir, "userdata"));
  writeFileSync(join(dir, "userdata", "environment-id"), "machine-id\n");
  writeFileSync(
    binary,
    `#!${process.execPath}
const args = process.argv.slice(2);
const [, command, id] = args;
const path = import.meta.dir;
const stdin = args.includes("-") ? await Bun.stdin.text() : "";
const schema = args.includes("--output-schema")
  ? await Bun.file(args[args.indexOf("--output-schema") + 1]).json() : undefined;
const { appendFileSync } = await import("node:fs");
appendFileSync(path + "/calls.jsonl", JSON.stringify({ args, stdin, schema }) + "\\n");
if (command === "show" && id === "slow") await Bun.sleep(20000);
if (command === "show" && id === "broken") process.exit(1);
if (command === "show") console.log(JSON.stringify({ thread: { title: id === "root" ? "Root thread" : "Thread " + id, parentThreadId: { child: "parent", parent: "root", orphan: "broken", cycle: "cycle" }[id] ?? null } }));
if (command === "send" && id === "offline") {
  console.error("Temporarily offline");
  process.exit(1);
}
if (command === "send" && id === "unknown") {
  console.error("Thread not found");
  process.exit(1);
}
if (command === "send" && schema) {
  const title = JSON.parse(stdin.split("\\n").at(-1)).artifact.title;
  console.log(JSON.stringify({ output: {
    action: ["Route", "Low confidence"].includes(title) ? "send" : title === "New" || title === "Unknown repo" ? "new_thread" : "ask",
    threadId: title === "Route" || title === "Low confidence" ? "id-0" : null,
    candidates: ["one", "two", "three", "four"].map(threadId => ({ threadId, title: threadId, reason: "Related" })),
    confidence: title === "Low confidence" ? 0.7 : 0.9, reason: "Routing reason"
  } }));
}
if (command === "send" && !schema) console.log(JSON.stringify({ threadId: id, delivery: "queued", link: "t3://threads/" + id }));
if (command === "start") {
  const router = args.includes("--provider");
  console.log(JSON.stringify({ threadId: router ? "router" : "new-thread" }));
}
if (command === "list") console.log(JSON.stringify(await Bun.file(path + "/threads.json").json()));
`,
  );
  chmodSync(binary, 0o700);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = originalXdg;
  if (originalArtifactsUrl === undefined) delete process.env.ARTIFACTS_URL;
  else process.env.ARTIFACTS_URL = originalArtifactsUrl;
  rmSync(dir, { recursive: true, force: true });
});

function calls() {
  return readFileSync(join(dir, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { args: string[]; stdin: string; schema?: { required: string[] } });
}

function git(...args: string[]) {
  const result = Bun.spawnSync(["git", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  if (!result.success) throw new Error(result.stderr.toString());
}

test("publish origin records the harness, credential-free repo, branch and T3 root", async () => {
  git("init", "-b", "origin-test");
  git("remote", "add", "origin", "https://example.test/Mochahub/Artifacts.git");
  expect(findT3(env)).toBe(binary);
  expect(await detectOrigin(dir, env)).toEqual({
    harness: "codex",
    repo: "mochahub/artifacts",
    branch: "origin-test",
    t3: { environmentId: "machine-id", threadId: "root", title: "Root thread" },
  });
  expect(calls().map(({ args }) => args)).toEqual(
    ["child", "parent", "root"].map((id) => ["thread", "show", id, "--json", "--messages", "0"]),
  );
});

test("publish origin falls back to the original thread after failures, cycles and timeouts", async () => {
  for (const id of ["orphan", "cycle", "slow"]) {
    const origin = await detectOrigin(dir, { ...env, T3CODE_THREAD_ID: id }, id === "slow" ? 100 : 5000);
    expect(origin.t3?.threadId).toBe(id);
  }
  expect(await detectOrigin(dir, { CLAUDECODE: "1" })).toEqual({ harness: "claude-code" });
  expect(await detectOrigin(dir, { CURSOR_AGENT: "1" })).toEqual({ harness: "cursor" });
  expect(await detectOrigin(dir, {})).toEqual({ harness: "other" });
  expect(await detectOrigin(dir, { ...env, T3CODE_CLI_PATH: join(dir, "missing") })).toEqual({
    harness: "codex",
    t3: { environmentId: "machine-id", threadId: "child" },
  });
});

const hostileMessage = 'Review this: $(echo bad); & "quotes" `command`\nSecond line';
const baseJob: DeliveryJob = {
  id: "home",
  kind: "comments",
  artifact: {
    id: "artifact",
    project: "docs",
    slug: "plan",
    title: "Plan",
    url: "https://example.test/docs/plan",
    type: "docs",
  },
  target: { environmentId: "machine-id", threadId: "existing" },
  message: hostileMessage,
  claim: "2026-12-05T12:00:00.000Z",
};
const routed = (title: string, repo = "mochahub/artifacts"): DeliveryJob => ({
  ...baseJob,
  id: title.toLowerCase().replaceAll(" ", "-"),
  target: null,
  artifact: { ...baseJob.artifact, title },
  route: { repo, summary: "A plan", candidates: [] },
});

test("the connector registers titles, then reports targeted sends, starts, routes, questions and failures", async () => {
  git("init");
  git("remote", "add", "origin", "git@github.com:mochahub/artifacts.git");
  const threads = Array.from({ length: 103 }, (_, i) => ({
    threadId: `id-${i}`,
    projectId: "project-id",
    title: `Thread ${i}`,
    settled: false,
    status: "idle",
    updatedAt: new Date(i * 1000).toISOString(),
    parentThreadId: null,
    messages: ["do not report"],
  }));
  writeFileSync(join(dir, "threads.json"), JSON.stringify(threads));

  const stop = new AbortController();
  const state: ConnectorState = {
    server: "https://example.test",
    label: "Test",
    environmentId: "machine-id",
    projects: [dir],
  };
  const jobs: DeliveryJob[] = [
    baseJob,
    {
      ...baseJob,
      id: "start",
      kind: "start",
      target: null,
      start: { t3ProjectId: "project-id", title: "Start a plan" },
    },
    routed("Route"),
    routed("Ask"),
    routed("Low confidence"),
    routed("New"),
    routed("Unknown repo", "different/repo"),
    { ...baseJob, id: "offline", target: { environmentId: "machine-id", threadId: "offline" } },
    { ...baseJob, id: "unknown", target: { environmentId: "machine-id", threadId: "unknown" } },
    { ...baseJob, id: "foreign", target: { environmentId: "foreign", threadId: "existing" } },
  ];
  const results = new Map();
  const states: ConnectorState[] = [];
  let homeReports = 0;
  let register: { projects: { id: string }[]; threads: ConnectorThread[] } | undefined;
  const fetch = async (url: Parameters<typeof originalFetch>[0], init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer test-token");
    if (path === "/api/connectors") {
      register = JSON.parse(String(init?.body));
      return Response.json({ id: "connector" });
    }
    if (path === "/api/connectors/connector/deliveries") {
      expect(new URL(String(url)).search).toBe("?wait=25&jobs=1");
      return Response.json(jobs);
    }
    if (path.endsWith("/home") && ++homeReports === 1) return Response.json({}, { status: 503 });
    results.set(path.split("/").at(-1), JSON.parse(String(init?.body)));
    if (results.size === jobs.length) stop.abort();
    return Response.json({});
  };
  globalThis.fetch = Object.assign(fetch, { preconnect: originalFetch.preconnect });
  await connectorLoop({
    client: new Client(state.server, "test-token"),
    state,
    run: t3Runner(findT3(env) ?? binary),
    persist: () => states.push({ ...state }),
    log: () => {},
    signal: stop.signal,
  });
  expect(register?.projects[0]?.id).toBe("project-id");
  expect(register?.threads).toHaveLength(100);
  expect(register?.threads[0]).toMatchObject({ threadId: "id-102", repo: "mochahub/artifacts" });
  expect(register?.threads[0]).not.toHaveProperty("messages");
  expect(states.map(({ connectorId, routerThreadId }) => [connectorId, routerThreadId])).toEqual([
    ["connector", undefined],
    ["connector", "router"],
  ]);
  expect(results.get("home")).toEqual({
    outcome: "sent",
    delivery: "queued",
    routedBy: "home",
    target: { environmentId: "machine-id", threadId: "existing" },
    link: "t3://threads/existing",
    title: "Thread existing",
    claim: baseJob.claim,
  });
  expect(results.get("start")).toMatchObject({
    outcome: "sent",
    delivery: "started",
    routedBy: "start",
    title: "Start a plan",
  });
  expect(results.get("route")).toMatchObject({
    outcome: "sent",
    routedBy: "router",
    target: { threadId: "id-0" },
  });
  expect(results.get("new")).toMatchObject({
    outcome: "sent",
    routedBy: "router",
    target: { threadId: "new-thread" },
  });
  for (const id of ["ask", "low-confidence", "unknown-repo"]) {
    expect(results.get(id)).toMatchObject({ outcome: "ask", reason: "Routing reason" });
    expect(results.get(id).candidates).toHaveLength(3);
  }
  expect(results.get("offline")).toMatchObject({ outcome: "failed", retry: true });
  expect(results.get("unknown")).toMatchObject({ outcome: "failed", retry: false });
  expect(results.get("foreign")).toMatchObject({ outcome: "failed", retry: false });

  expect(homeReports).toBe(2);
  const invocations = calls();
  expect(invocations.filter(({ args }) => args[2] === "existing").map(({ args }) => args[1])).toEqual([
    "send",
    "show",
  ]);
  expect(invocations.find(({ args }) => args[2] === "existing")).toEqual({
    args: ["thread", "send", "existing", "-", "--json"],
    stdin: hostileMessage,
  });
  expect(invocations.filter(({ args }) => args.includes("claude-haiku-5-5"))).toHaveLength(1);
  expect(invocations.find(({ schema }) => schema)?.schema?.required.sort()).toEqual([
    "action",
    "candidates",
    "confidence",
    "reason",
    "threadId",
  ]);
  expect(invocations.find(({ schema }) => schema)?.stdin).not.toContain(hostileMessage);
});

test("the router can pick a session that started after the last listing", async () => {
  writeFileSync(join(dir, "threads.json"), "[]");
  const stop = new AbortController();
  let result: unknown;
  const fetch = async (url: Parameters<typeof originalFetch>[0], init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/connectors") return Response.json({ id: "connector" });
    if (path === "/api/connectors/connector/deliveries") {
      const started = {
        threadId: "id-0",
        projectId: "project-id",
        title: "Just started",
        settled: false,
        status: "idle",
        updatedAt: "2026-12-29T12:00:00.000Z",
        parentThreadId: null,
      };
      writeFileSync(join(dir, "threads.json"), JSON.stringify([started]));
      return Response.json([routed("Route")]);
    }
    result = JSON.parse(String(init?.body));
    stop.abort();
    return Response.json({});
  };
  globalThis.fetch = Object.assign(fetch, { preconnect: originalFetch.preconnect });
  await connectorLoop({
    client: new Client("https://example.test", "test-token"),
    state: {
      server: "https://example.test",
      label: "Test",
      environmentId: "machine-id",
      projects: [dir],
      routerThreadId: "router",
    },
    run: t3Runner(binary),
    persist: () => {},
    log: () => {},
    signal: stop.signal,
  });
  expect(result).toMatchObject({ outcome: "sent", routedBy: "router", target: { threadId: "id-0" } });
});

test("router auto-send requires a supplied or registered thread", async () => {
  const candidate = { threadId: "suggestion", title: "Suggestion", reason: "Related" };
  const selected = {
    threadId: "selected",
    title: "Selected",
    projectId: "project",
    settled: false,
    status: "idle",
    updatedAt: "2026-12-05",
  };
  const sentTo: string[] = [];
  const handle = deliveryHandler(
    async (args) => {
      if (args.includes("--output-schema")) {
        return {
          output: {
            action: "send",
            threadId: selected.threadId,
            candidates: [candidate],
            confidence: 1,
            reason: "Same repo",
          },
        };
      }
      const threadId = args[2] ?? "";
      if (args[1] === "show") return { thread: { title: "Selected" } };
      sentTo.push(threadId);
      return { threadId, delivery: "queued" };
    },
    {
      server: "https://example.test",
      label: "Test",
      environmentId: "machine-id",
      projects: [],
      routerThreadId: "router",
    },
    () => {},
  );
  const job = routed("Check");
  expect(await handle(job, [], new Set())).toEqual({
    outcome: "ask",
    candidates: [candidate],
    reason: "Same repo",
  });
  expect(sentTo).toEqual([]);
  expect(
    await handle({ ...job, route: { repo: null, summary: null, candidates: [selected] } }, [], new Set()),
  ).toMatchObject({ outcome: "sent" });
  expect(await handle(job, [], new Set([selected.threadId]))).toMatchObject({ outcome: "sent" });
  expect(sentTo).toEqual(["selected", "selected"]);
});

test("the local MCP publish tool validates and forwards origin as one argument", () => {
  const origin = { harness: "codex", branch: "--json", t3: { environmentId: "machine", threadId: "thread" } };
  const args = toolCommand("artifacts_publish", { message: "Change", origin }) ?? [];
  expect(args.slice(0, 3)).toEqual(["--json", "publish", "--message=Change"]);
  expect(args).toHaveLength(4);
  expect(args[3]).toStartWith("--origin=");
  expect(JSON.parse(args[3]?.slice("--origin=".length) ?? "")).toEqual(origin);
  expect(() => toolCommand("artifacts_publish", { message: "Change", origin: { t3: {} } })).toThrow(
    "Invalid publish origin",
  );
});

test("service definitions preserve paths and arguments without invoking a shell", () => {
  const args = ["/opt/a & b%$ artifacts", "connect", "t3", "--foreground"];
  const plist = launchAgent(args, "/logs/test <one>.log", { T3CODE_HOME: "/folder & name" });
  expect(plist).toContain("<string>/opt/a &amp; b%$ artifacts</string>");
  expect(plist).toContain("<key>KeepAlive</key><true/>");
  expect(plist.match(/\/logs\/test &lt;one&gt;.log/g)).toHaveLength(2);
  expect(plist).toContain("<key>T3CODE_HOME</key><string>/folder &amp; name</string>");
  const unit = systemdUnit(args, { T3CODE_HOME: "/folder % name" });
  expect(unit).toContain('ExecStart=:"/opt/a & b%%$ artifacts" "connect" "t3" "--foreground"');
  expect(unit).toContain('Environment="T3CODE_HOME=/folder %% name"');
  expect(unit).toContain("WantedBy=default.target");
});
