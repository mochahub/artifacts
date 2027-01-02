import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { capOutput } from "../src/commands/mcp.ts";
import { saveServer } from "../src/config.ts";
import { UsageError } from "../src/output.ts";
import { artifactRef } from "../src/target.ts";
import { cli, sandbox } from "./sandbox.ts";

// Every one of these stops before a request is made, so none needs a server.
describe("arguments that end up in a URL or a port", () => {
  test("a port is a number with room above it", async () => {
    const box = sandbox();
    for (const port of ["abc", "0", "70000", "1.5"]) {
      const dev = await cli(["dev", "--port", port], box.env);
      expect(dev.code).toBe(2);
      expect(dev.stderr).toContain("--port wants a number");
      expect((await cli(["setup", "--docker", "--port", port], box.env)).code).toBe(2);
    }
  });

  test("an artifact is project/slug in the characters slugs use", () => {
    expect(artifactRef("demo/small")).toEqual({ project: "demo", slug: "small" });
    for (const bad of ["../x", "demo/..", "a/b/c", "Demo/small", "demo/sm all"]) {
      expect(() => artifactRef(bad)).toThrow(UsageError);
    }
  });

  test("versions and data keys can't carry a path or a second parameter", async () => {
    const box = sandbox();
    for (const args of [
      ["delete", "--version", "1/../2"],
      ["undelete", "--version", "x"],
      ["logs", "--version", "1&after=0"],
      ["diff", "1", "2/3"],
      ["versions", "name", "1&x=2", "label"],
      ["data", "get", "../../logs"],
      ["dev", "--trusted-origin", "http://insecure.example.test"],
      ["lint", "--trusted-origin", "https://*.example.test"],
      ["org", "trusted-origins", "add", "https://example.test/path"],
      ["org", "trusted-origins", "remove", "https://user:pass@example.test"],
    ]) {
      const result = await cli(args, box.env);
      expect(result.code).toBe(2);
    }
  });

  test("each command takes its own flags, and --version is a number where it names a version", async () => {
    const box = sandbox();
    const other = await cli(["status", "--docker"], box.env);
    expect(other.code).toBe(2);
    expect(other.stderr).toContain("--docker");
    expect((await cli(["status", "--version"], box.env)).stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    expect((await cli(["read", "demo/small", "--version=x"], box.env)).stderr).toContain(
      '--version must be a number, not "x"',
    );
    // Global flags before the command still count.
    expect((await cli(["--json", "search", "x"], box.env)).stderr).toContain(
      "Usage: artifacts search <words>",
    );
  });

  test("init does not take an object's own name for a kind", async () => {
    const box = sandbox();
    const result = await cli(["init", "--kind", "constructor"], box.env, box.home);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--kind is canvas");
  });
});

describe("a mistake on the command line", () => {
  const box = sandbox();
  const failing = async (...args: string[]) => {
    const { code, stderr, stdout } = await cli(args, box.env, box.home);
    expect({ code, stdout }).toEqual({ code: 2, stdout: "" });
    return stderr.trimEnd().split("\n");
  };

  test("an unknown command names the ones there are, and an unknown flag the command's own", async () => {
    const unknown = await failing("publsh");
    expect(unknown[0]).toContain('Unknown command "publsh"');
    expect(unknown[0]).toContain(" publish,");
    expect(unknown.at(-1)).toContain("--help");
    expect(await failing("lint", "--bogus")).toEqual([
      "Unknown option '--bogus'.",
      "Usage: artifacts lint [<slug>] [--trusted-origin <origin>]…",
    ]);
  });

  test("--help after a command shows that command", async () => {
    const { code, stdout } = await cli(["pull", "--help"], box.env);
    expect(code).toBe(0);
    expect(stdout.trimEnd().split("\n")).toEqual([
      "Usage: artifacts pull <project>/<slug> [--version <n>] [--dir <path>] [--force]",
      "It also takes --json and --server <url|name>.",
    ]);
  });

  test("a subcommand's error shows its own form", async () => {
    expect(await failing("wiki", "show")).toEqual(["Usage: artifacts wiki show <slug> [--json]"]);
    expect((await failing("page", "save"))[0]).toStartWith("Usage: artifacts page save ");
    expect((await failing("data"))[0]).toStartWith("Usage: artifacts data ls");
  });

  test("words left over are refused, so a reply without quotes isn't cut to its first word", async () => {
    expect((await failing("reply", "3", "moved", "the", "button", "--fixed"))[0]).toContain(
      '"the" is one argument',
    );
    expect((await failing("logs", "demo/small"))[0]).toContain('"demo/small" is one argument');
  });

  test("with no folder or no server, it says how to get one", async () => {
    const at = async (...args: string[]) => (await cli(args, box.env, box.home)).stderr;
    expect(await at("lint")).toContain("artifacts pull <project>/<slug>");
    expect(await at("dev", "plan")).toContain("artifacts init plan");
    expect(await at("search", "forest")).toContain("artifacts login <url>");
  });
});

describe("the server list", () => {
  test("signing in again keeps the name, which the Railway folder is named after", () => {
    const box = sandbox();
    process.env.XDG_CONFIG_HOME = box.env.XDG_CONFIG_HOME;
    try {
      const railway = { projectId: "p", service: "artifacts" };
      saveServer({ url: "https://art.example.com", name: "artifacts", railway });
      saveServer({ url: "https://art.example.com", name: "art.example.com" });
      const [server] = JSON.parse(
        readFileSync(join(box.env.XDG_CONFIG_HOME as string, "artifacts/config.json"), "utf8"),
      ).servers;
      expect(server).toMatchObject({ name: "artifacts", railway, default: true });
    } finally {
      delete process.env.XDG_CONFIG_HOME;
    }
  });
});

describe("MCP answers", () => {
  test("are cut off before they fill a model's context", () => {
    expect(capOutput("short")).toBe("short");
    const cut = capOutput("x".repeat(250_000));
    expect(cut.length).toBeLessThan(101_000);
    expect(cut).toContain("150000 more characters");
  });
});
