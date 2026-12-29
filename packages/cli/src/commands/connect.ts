import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Client } from "../client.ts";
import type { Input } from "../command.ts";
import { home, pickServer } from "../config.ts";
import { getStoredToken } from "../credentials/index.ts";
import { repoRoot } from "../git.ts";
import { CliError, type Output, UsageError } from "../output.ts";
import { connectorLoop } from "../t3/loop.ts";
import { environmentId, findT3, t3Home, t3Runner } from "../t3/runner.ts";
import { connectorService, serviceCommand } from "../t3/service.ts";
import { type ConnectorState, readState, saveState } from "../t3/state.ts";

const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;

/** A `[mcp_servers.artifacts]` block, replacing any there was. Everything else in the file stays. */
export function codexConfig(current: string, url: string, tokenEnv?: string) {
  const block = [
    "[mcp_servers.artifacts]",
    `url = ${JSON.stringify(url)}`,
    ...(tokenEnv ? [`bearer_token_env_var = ${JSON.stringify(tokenEnv)}`] : []),
  ].join("\n");
  const lines = current.split("\n");
  const start = lines.findIndex((line) => line.trim() === "[mcp_servers.artifacts]");
  if (start < 0) return `${current}${current && !current.endsWith("\n") ? "\n\n" : ""}${block}\n`;
  const after = lines.findIndex((line, i) => i > start && line.trim().startsWith("["));
  const end = after < 0 ? lines.length : after;
  return [...lines.slice(0, start), block, ...(after < 0 ? [] : ["", ...lines.slice(end)])].join("\n");
}

/**
 * `artifacts mcp install` (07): opt-in, because the skill and a connector side by side give an agent
 * every tool twice. Claude Code owns its config, so its own command writes it.
 */
export function mcpInstall(
  {
    flags: { "token-env": tokenEnv, ...flags },
  }: Input<string, { claude?: boolean; codex?: boolean; "token-env"?: string; server?: string }>,
  out: Output,
) {
  if (tokenEnv && !ENV_NAME.test(tokenEnv)) {
    throw new UsageError("--token-env wants the name of an environment variable.");
  }
  const url = `${pickServer(flags.server)}/api/mcp`;
  const both = !flags.claude && !flags.codex;
  const done: string[] = [];
  if (flags.claude || both) {
    const header = tokenEnv ? ["--header", `Authorization: Bearer \${${tokenEnv}}`] : [];
    // User scope: Claude Code's default ties a server to the folder this happens to run in.
    const args = [
      "claude",
      "mcp",
      "add",
      "--transport",
      "http",
      "--scope",
      "user",
      ...header,
      "artifacts",
      url,
    ];
    const found = Bun.which("claude");
    if (found) {
      const added = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" });
      if (!added.success) throw new CliError(`claude mcp add failed:\n${added.stderr.toString()}`);
      done.push("claude");
    } else if (flags.claude) {
      throw new CliError(`Claude Code isn't on this machine's PATH. Run this where it is: ${args.join(" ")}`);
    }
  }
  if (flags.codex || both) {
    const path = join(process.env.CODEX_HOME ?? join(home(), ".codex"), "config.toml");
    mkdirSync(dirname(path), { recursive: true });
    const current = existsSync(path) ? readFileSync(path, "utf8") : "";
    writeFileSync(path, codexConfig(current, url, tokenEnv));
    done.push("codex");
  }
  out.result({ url, installed: done }, () => {
    out.say(`✓ ${done.join(" and ")} will use ${url}`);
    if (!tokenEnv) {
      if (done.includes("codex")) out.say("  Sign in with: codex mcp login artifacts");
      if (done.includes("claude")) out.say("  In Claude Code, run /mcp and sign in.");
    }
  });
}

/** Builds the next saved state on `artifacts connect t3`, preserving T3-scoped ids on the same environment. */
export function nextConnectorState(
  saved: ConnectorState | undefined,
  next: { server: string; environmentId: string; label: string; projects: string[] },
): ConnectorState {
  const sameEnvironment = saved?.environmentId === next.environmentId;
  return {
    ...next,
    connectorId: sameEnvironment && saved?.server === next.server ? saved.connectorId : undefined,
    routerThreadId: sameEnvironment ? saved?.routerThreadId : undefined,
    jobProject: sameEnvironment ? saved?.jobProject : undefined,
  };
}

export async function connectT3(
  input: Input<
    "sub",
    {
      label?: string;
      project?: string[];
      foreground?: boolean;
      status?: boolean;
      uninstall?: boolean;
      server?: string;
    }
  >,
  out: Output,
) {
  const { flags } = input;
  if (
    input.args.sub !== "t3" ||
    input.rest.length !== 1 ||
    [flags.status, flags.uninstall, flags.foreground].filter(Boolean).length > 1
  )
    throw input.usage();

  if (flags.status) {
    const service = connectorService();
    const state = readState() ?? null;
    const loaded = service.loaded();
    out.result({ state, loaded, service: service.path }, () => {
      out.say(`Connector service is ${loaded ? "loaded" : "unloaded"}.`);
      if (state) out.say(JSON.stringify(state, null, 2));
    });
    return;
  }
  if (flags.uninstall) {
    connectorService().uninstall();
    out.result({ uninstalled: true }, () => out.say("Removed the connector service."));
    return;
  }

  const saved = readState();
  const server = pickServer(flags.server ?? saved?.server);
  const token = await getStoredToken(server);
  if (!token) throw new CliError(`Sign in first with artifacts login ${server}.`);
  const binary = findT3();
  if (!binary) throw new CliError("Could not find T3. Set T3CODE_CLI_PATH to its executable.");
  const id = environmentId();
  if (!id) throw new CliError("Could not read the T3 environment id. Open T3 to initialize this machine.");
  const label = flags.label?.trim() ?? saved?.label ?? hostname().slice(0, 60);
  if (!label || label.length > 60) throw new UsageError("--label needs 1 to 60 characters.");
  const projects = [
    ...new Set(flags.project?.map((path) => resolve(path)) ?? saved?.projects ?? [repoRoot()]),
  ];
  if (projects.length > 200 || projects.some((path) => path.length > 500))
    throw new UsageError("Specify up to 200 T3 project paths, each at most 500 characters.");
  if (process.platform === "darwin" && !flags.foreground) {
    const guarded = ["Desktop", "Documents", "Downloads"].map((folder) => join(home(), folder).toLowerCase());
    for (const path of projects) {
      if (guarded.some((folder) => path.toLowerCase().startsWith(`${folder}/`)))
        out.say(
          `! ${path} is in a folder macOS guards from background services; the connector may wait on a privacy prompt there. Move the project, or allow it in System Settings, Privacy & Security, Files and Folders.`,
        );
    }
  }
  const state = nextConnectorState(saved, { server, environmentId: id, label, projects });
  const persist = () => saveState(state);

  if (!flags.foreground) {
    const service = connectorService();
    persist();
    service.install(serviceCommand(), {
      T3CODE_CLI_PATH: resolve(binary),
      T3CODE_HOME: resolve(t3Home()),
      ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
      ...(process.env.ARTIFACTS_CREDENTIALS === "file" ? { ARTIFACTS_CREDENTIALS: "file" } : {}),
      ...(process.env.XDG_CONFIG_HOME ? { XDG_CONFIG_HOME: resolve(process.env.XDG_CONFIG_HOME) } : {}),
    });
    out.result({ service: service.path }, () =>
      out.say(`Installed the connector service at ${service.path}.`),
    );
    return;
  }

  persist();
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    await connectorLoop({
      client: new Client(server, token),
      run: t3Runner(binary),
      state,
      persist,
      log: out.say,
      signal: stop.signal,
    });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}
