import type { Origin } from "@artifacts/schema";
import { z } from "zod";
import { gitRepo } from "../git.ts";
import { environmentId, findT3, t3Position, t3Runner } from "./runner.ts";

function harness(env: NodeJS.ProcessEnv): string {
  if (env.CLAUDECODE) return "claude-code";
  const keys = Object.keys(env);
  if (keys.some((key) => key.startsWith("CODEX_"))) return "codex";
  if (keys.some((key) => key.startsWith("CURSOR_"))) return "cursor";
  return "other";
}

const Thread = z.object({
  thread: z.object({
    title: z.string().nullish(),
    parentThreadId: z.string().min(1).max(200).nullish(),
  }),
});

/** The thread an agent's work belongs to, walked up from a subagent's, and its title for the viewer. */
async function rootThread(
  threadId: string,
  binary: string,
  timeout: number,
): Promise<{ threadId: string; title?: string }> {
  const run = t3Runner(binary);
  const visited = new Set<string>();
  let current = threadId;
  try {
    for (let hop = 0; hop < 10 && !visited.has(current); hop++) {
      visited.add(current);
      const response = Thread.parse(
        await run(["thread", "show", t3Position(current), "--json", "--messages", "0"], undefined, timeout),
      );
      const parent = response.thread.parentThreadId;
      if (!parent) {
        const title = response.thread.title?.trim().slice(0, 200);
        return title ? { threadId: current, title } : { threadId: current };
      }
      current = parent;
    }
  } catch {
    // A missing or unresponsive T3 must never stop a publish.
  }
  return { threadId };
}

export async function detectOrigin(cwd = process.cwd(), env = process.env, timeout = 5_000): Promise<Origin> {
  const origin: Origin = { harness: harness(env) };
  try {
    const repo = gitRepo(cwd);
    if (repo && repo.length <= 300) origin.repo = repo;
    const branch = Bun.spawnSync(["git", "branch", "--show-current"], {
      cwd,
      stdout: "pipe",
      stderr: "ignore",
    })
      .stdout.toString()
      .trim();
    if (branch && branch.length <= 200) origin.branch = branch;
  } catch {
    // Git is optional.
  }
  const given = env.T3CODE_THREAD_ID?.trim();
  const id = given ? environmentId(env) : undefined;
  if (given && given.length <= 200 && id) {
    const binary = findT3(env);
    origin.t3 = {
      environmentId: id,
      ...(binary ? await rootThread(given, binary, timeout) : { threadId: given }),
    };
  }
  return origin;
}
