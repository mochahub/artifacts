import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claim, startTestServer, type TestServer, testPort } from "../../../apps/server/test/helpers.ts";
import { makeAccount } from "../../../apps/server/test/publish-helper.ts";
import { cli, sandbox, start } from "./sandbox.ts";

describe("trusted origins via CLI and CLI-backed MCP", () => {
  let t: TestServer;
  let url: string;
  let orgId: string;
  const adminBox = sandbox();
  const memberBox = sandbox();

  const writeAuth = (home: string, token: string) => {
    const dir = join(home, ".config/artifacts");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({ servers: [{ url, name: "local", default: true }] }),
    );
    writeFileSync(join(dir, "credentials.json"), JSON.stringify({ [url]: token }));
  };

  beforeAll(async () => {
    const port = testPort();
    url = `http://127.0.0.1:${port}`;
    t = await startTestServer({ PUBLIC_URL: url, MORE_URLS: "", PORT: String(port) });
    const owner = await claim(t);
    orgId = owner.orgId;
    const member = await makeAccount(t, orgId, "member");
    writeAuth(adminBox.home, owner.token);
    writeAuth(memberBox.home, member.token);
  });
  afterAll(() => t.stop());

  async function mcpCalls(
    env: Record<string, string>,
    calls: { id: number; name: string; arguments?: Record<string, unknown> }[],
  ) {
    const child = start(["mcp"], env);
    for (const call of calls) {
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: call.id,
          method: "tools/call",
          params: { name: call.name, arguments: call.arguments ?? {} },
        })}\n`,
      );
    }
    child.stdin.end();
    const lines = (await new Response(child.stdout).text())
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { id: number; result: { isError?: boolean; content: { text: string }[] } },
      );
    return (id: number) => {
      const found = lines.find((line) => line.id === id);
      if (!found) throw new Error(`Missing response for id ${id}`);
      return found.result;
    };
  }

  test("admin can list, add and remove via CLI", async () => {
    const initial = await cli(["org", "trusted-origins", "--json"], adminBox.env);
    expect(initial.code).toBe(0);
    expect(JSON.parse(initial.stdout)).toEqual({ trustedOrigins: [] });

    const added = await cli(
      ["org", "trusted-origins", "add", "https://PHOTOS.Example.Test:443/", "--json"],
      adminBox.env,
    );
    expect(added.code).toBe(0);
    expect(JSON.parse(added.stdout)).toEqual({
      origin: "https://photos.example.test",
      added: true,
      trustedOrigins: ["https://photos.example.test"],
    });

    const listed = await cli(["org", "trusted-origins", "list", "--json"], adminBox.env);
    expect(listed.code).toBe(0);
    expect(JSON.parse(listed.stdout)).toEqual({ trustedOrigins: ["https://photos.example.test"] });

    const removed = await cli(
      ["org", "trusted-origins", "remove", "https://photos.example.test", "--json"],
      adminBox.env,
    );
    expect(removed.code).toBe(0);
    expect(JSON.parse(removed.stdout)).toEqual({
      origin: "https://photos.example.test",
      removed: true,
      trustedOrigins: [],
    });
  });

  test("admin can list, add and remove via CLI-backed stdio MCP, and members are refused", async () => {
    const admin = await mcpCalls(adminBox.env, [
      {
        id: 1,
        name: "artifacts_trusted_origins_add",
        arguments: { origin: "https://NAS.Example.Test:8443" },
      },
      { id: 2, name: "artifacts_trusted_origins_list" },
      {
        id: 3,
        name: "artifacts_trusted_origins_remove",
        arguments: { origin: "https://nas.example.test:8443" },
      },
    ]);
    expect(admin(1).isError).toBeUndefined();
    expect(JSON.parse(admin(1).content[0]?.text as string)).toEqual({
      origin: "https://nas.example.test:8443",
      added: true,
      trustedOrigins: ["https://nas.example.test:8443"],
    });
    expect(JSON.parse(admin(2).content[0]?.text as string)).toEqual({
      trustedOrigins: ["https://nas.example.test:8443"],
    });
    expect(JSON.parse(admin(3).content[0]?.text as string)).toEqual({
      origin: "https://nas.example.test:8443",
      removed: true,
      trustedOrigins: [],
    });

    const member = await mcpCalls(memberBox.env, [
      { id: 1, name: "artifacts_trusted_origins_list" },
      {
        id: 2,
        name: "artifacts_trusted_origins_add",
        arguments: { origin: "https://nas.example.test:8443" },
      },
    ]);
    expect(member(1).isError).toBe(true);
    expect(member(2).isError).toBe(true);
  }, 30_000);
});
