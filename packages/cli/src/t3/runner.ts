import { readFileSync } from "node:fs";
import { join } from "node:path";
import { home } from "../config.ts";
import { CliError } from "../output.ts";

export function t3Home(env = process.env) {
  return env.T3CODE_HOME || join(env.HOME ?? home(), ".t3");
}

export function environmentId(env = process.env): string | undefined {
  try {
    const id = readFileSync(join(t3Home(env), "userdata", "environment-id"), "utf8").trim();
    return id && id.length <= 200 ? id : undefined;
  } catch {
    return undefined;
  }
}

export function findT3(env = process.env) {
  const options = { PATH: env.PATH };
  if (env.T3CODE_CLI_PATH) return Bun.which(env.T3CODE_CLI_PATH, options);
  return Bun.which(join(t3Home(env), "bin", "t3"), options) ?? Bun.which("t3", options);
}

export type T3ErrorKind =
  | "project_exists"
  | "missing_project"
  | "missing_thread"
  | "missing_model"
  | "timeout"
  | "other";

export class T3Error extends CliError {
  constructor(
    message: string,
    readonly retry: boolean,
    readonly kind: T3ErrorKind = "other",
  ) {
    super(message);
  }
}

/** T3 ids and project paths occupy positional arguments, so they must not look like switches. */
export function t3Position(value: string) {
  if (!value || value.startsWith("-") || value.includes("\0"))
    throw new T3Error("Invalid T3 thread or project identifier.", false);
  return value;
}

function classifyFailure(command: string, details: string): T3Error {
  if (/ProjectAlreadyExistsError/i.test(details)) {
    return new T3Error(`${command} failed because the project already exists.`, false, "project_exists");
  }
  if (/is not advertised by provider/i.test(details)) {
    return new T3Error(
      `${command} failed because the requested model is unavailable.`,
      false,
      "missing_model",
    );
  }
  if (/No T3 Code project matches|project[^\n]*(?:not found|does not exist)|unknown project/i.test(details)) {
    return new T3Error(`${command} failed because the project was missing.`, false, "missing_project");
  }
  if (/The thread was not found|thread[^\n]*(?:not found|does not exist)|unknown thread/i.test(details)) {
    return new T3Error(`${command} failed because the thread was missing.`, false, "missing_thread");
  }
  return new T3Error(`${command} failed.`, true, "other");
}

export function t3Runner(binary: string) {
  return async (args: string[], message?: string, timeout = 30_000): Promise<unknown> => {
    const command = `t3 ${args.slice(0, 2).join(" ")}`;
    const signal = AbortSignal.timeout(timeout);
    let child: ReturnType<typeof Bun.spawn<"ignore" | Blob, "pipe", "pipe">>;
    try {
      child = Bun.spawn([binary, ...args], {
        stdin: message === undefined ? "ignore" : new Blob([message]),
        stdout: "pipe",
        stderr: "pipe",
        signal,
        killSignal: "SIGKILL",
      });
    } catch {
      throw new T3Error(`Could not run ${command}.`, true);
    }
    try {
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (signal.aborted) throw new T3Error(`${command} timed out.`, true, "timeout");
      const expectJson = args.includes("--json");
      let parsed: unknown;
      if (stdout) {
        try {
          parsed = JSON.parse(stdout);
        } catch {
          // Non-JSON output is normal for commands without --json (e.g. `t3 project add`) and on error exits.
        }
      }
      const errorField =
        parsed && typeof parsed === "object" && "error" in parsed
          ? (parsed as { error?: unknown }).error
          : undefined;
      if (code !== 0 || (expectJson && errorField)) {
        const details = [
          stderr,
          errorField ? JSON.stringify(errorField) : "",
          parsed === undefined ? stdout : "",
        ].join("\n");
        throw classifyFailure(command, details);
      }
      if (expectJson) {
        if (parsed === undefined) throw new T3Error(`${command} returned an unreadable result.`, true);
        return parsed;
      }
      return parsed ?? stdout;
    } catch (error) {
      if (error instanceof T3Error) throw error;
      if (signal.aborted) throw new T3Error(`${command} timed out.`, true, "timeout");
      throw new T3Error(`${command} returned an unreadable result.`, true);
    }
  };
}

export type T3Runner = ReturnType<typeof t3Runner>;
