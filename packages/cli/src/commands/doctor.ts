import { existsSync } from "node:fs";
import { meta as serverMeta } from "../admin.ts";
import { Client } from "../client.ts";
import type { Input } from "../command.ts";
import { pickServer } from "../config.ts";
import { getToken } from "../credentials/index.ts";
import { CliError, type Output } from "../output.ts";
import { helperInstalled } from "../render/install.ts";
import { detectedExtraSkillDirs, skillCurrent, skillDirs } from "../skill/install.ts";
import { olderThan, VERSION } from "../version.ts";

type Check = { name: string; ok: boolean; detail: string };

/** Each check says what's wrong and how to fix it (07). */
export async function doctor({ flags }: Input<never, { server?: string }>, out: Output) {
  const checks: Check[] = [{ name: "cli", ok: true, detail: `Version ${VERSION}` }];
  let url: string | null = null;
  try {
    url = pickServer(flags.server);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    checks.push({ name: "server", ok: false, detail: error.message });
  }
  if (url) {
    try {
      const meta = await serverMeta(url);
      checks.push({ name: "server", ok: true, detail: `${url} runs ${meta.version}` });
      if (olderThan(VERSION, meta.minCliVersion)) {
        checks.push({ name: "version", ok: false, detail: "This CLI is too old. Run artifacts upgrade." });
      }
    } catch (error) {
      checks.push({ name: "server", ok: false, detail: (error as Error).message });
    }
    const token = await getToken(url);
    if (!token) {
      checks.push({ name: "sign-in", ok: false, detail: `Not signed in. Run artifacts login ${url}` });
    } else {
      try {
        const me = (await new Client(url, token).get("/api/me")) as { scopes?: string[] };
        if (me.scopes && !me.scopes.includes("edit"))
          checks.push({ name: "edit scope", ok: false, detail: "Run artifacts login again to edit pages." });
        checks.push({ name: "sign-in", ok: true, detail: "The token is valid." });
      } catch (error) {
        checks.push({ name: "sign-in", ok: false, detail: `${(error as Error).message}` });
      }
    }
  }
  const { claude, codex, agents } = skillDirs();
  const allTargets = [claude, codex, agents, ...detectedExtraSkillDirs()];
  const current = allTargets.filter(skillCurrent);
  const stale = allTargets.filter((dir) => existsSync(dir) && !skillCurrent(dir));
  checks.push({
    name: "skill",
    ok: current.length > 0 && stale.length === 0,
    detail:
      stale.length > 0
        ? `Out of date in ${stale.join(", ")}. Run artifacts skill install.`
        : current.length > 0
          ? `Current in ${current.join(", ")}`
          : "Not installed. Run artifacts skill install.",
  });
  const webkit = helperInstalled();
  checks.push({
    name: "webkit",
    ok: webkit,
    detail: webkit ? "Installed." : "Installs itself on the first render.",
  });
  const ok = checks.every((check) => check.ok || check.name === "webkit");
  out.result({ ok, checks }, () => {
    for (const check of checks) out.say(`${check.ok ? "✓" : "✗"} ${check.name}  ${check.detail}`);
  });
  if (!ok) process.exitCode = 1;
}
