import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OrgInfo, TrustedOriginAdded, TrustedOriginRemoved, TrustedOriginsList } from "@artifacts/schema";
import { eq } from "drizzle-orm";
import { tokens } from "../../src/db/schema.ts";
import { claim, contentFor, OWNER, signIn, startTestServer, type TestServer } from "../helpers.ts";
import { makeAccount, published } from "../publish-helper.ts";

const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
const CLIENT_ID = "https://client.example.test/oauth/client.json";
const REDIRECT = "https://client.example.test/callback";

describe("organization trusted origins", () => {
  let t: TestServer;
  let ownerCookie: string;
  let ownerToken: string;
  let orgId: string;
  let artifactId: string;

  beforeAll(async () => {
    t = await startTestServer(
      {},
      {
        clientMetadata: async () => ({
          client_id: CLIENT_ID,
          client_name: "Test Client",
          redirect_uris: [REDIRECT],
          token_endpoint_auth_method: "none",
        }),
      },
    );
    const owner = await claim(t);
    ownerToken = owner.token;
    orgId = owner.orgId;
    ownerCookie = await signIn(t, OWNER.email, OWNER.password);
    artifactId = (await published(t, ownerToken, { slug: "trusted-origin-demo" })).id;
  });
  afterAll(() => t.stop());

  const cspOf = async () => {
    const content = await contentFor(t, artifactId, { cookie: ownerCookie });
    const response = await content.fetch("index.html");
    expect(response.status).toBe(200);
    return response.headers.get("content-security-policy") as string;
  };
  const directive = (csp: string, name: string) =>
    csp
      .split("; ")
      .find((entry) => entry.startsWith(`${name} `))
      ?.slice(name.length + 1);

  const mcpCall = (bearer: string, name: string, args: Record<string, unknown> = {}) =>
    t.api("/api/mcp", {
      method: "POST",
      bearer,
      json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    });

  async function oauthToken(cookie: string, scope = "read comment publish edit") {
    const verifier = "verifier-trusted-origins-test-12345678901234567890";
    const qs = new URLSearchParams({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      code_challenge: s256(verifier),
      code_challenge_method: "S256",
      resource: "http://viewer.test/api/mcp",
      scope,
    });
    const consent = await t.api(`/api/oauth/consent?${qs}`, { cookie });
    expect(consent.status).toBe(200);
    const approved = await t.api("/api/oauth/consent", {
      method: "POST",
      cookie,
      json: { approve: true, request: Object.fromEntries(qs) },
    });
    expect(approved.status).toBe(200);
    const { redirect } = (await approved.json()) as { redirect: string };
    const code = new URL(redirect).searchParams.get("code") as string;
    const exchanged = await t.api("/api/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT,
        resource: "http://viewer.test/api/mcp",
      }).toString(),
    });
    expect(exchanged.status).toBe(200);
    return ((await exchanged.json()) as { access_token: string }).access_token;
  }

  test("default closed, and public /api/meta never reveals trusted origins", async () => {
    const list = TrustedOriginsList.parse(
      await (await t.api("/api/org/trusted-origins", { cookie: ownerCookie })).json(),
    );
    expect(list.trustedOrigins).toEqual([]);
    const csp = await cspOf();
    expect(directive(csp, "connect-src")).toBe("http://content.test");
    expect(directive(csp, "script-src")).toBe("http://content.test 'unsafe-inline' 'wasm-unsafe-eval'");
    expect(csp).toContain("sandbox allow-scripts");
    expect(csp).not.toContain("allow-same-origin");
    const meta = (await (await t.api("/api/meta")).json()) as Record<string, unknown>;
    expect(meta.trustedOrigins).toBeUndefined();
  });

  test("add/remove normalizes, deduplicates, rejects invalid origins, and updates only img/media/connect CSP", async () => {
    for (const bad of [
      "http://media.example.test",
      "https://*.example.test",
      "https://user:pass@media.example.test",
      "https://@media.example.test",
      "https://media.example.test/photos",
      "https://media.example.test/a/..",
      "https://media.example.test/?a=1",
      "https://media.example.test#top",
      "https://media.example.test; script-src *",
      "media.example.test",
    ]) {
      const res = await t.api("/api/org/trusted-origins", {
        method: "POST",
        cookie: ownerCookie,
        json: { origin: bad },
      });
      expect(res.status).toBe(400);
    }

    const first = TrustedOriginAdded.parse(
      await (
        await t.api("/api/org/trusted-origins", {
          method: "POST",
          cookie: ownerCookie,
          json: { origin: "https://MEDIA.Example.Test:443/" },
        })
      ).json(),
    );
    expect(first).toEqual({
      origin: "https://media.example.test",
      added: true,
      trustedOrigins: ["https://media.example.test"],
    });

    // Adding the same origin again is idempotent and deduplicated.
    const dup = TrustedOriginAdded.parse(
      await (
        await t.api("/api/org/trusted-origins", {
          method: "POST",
          bearer: ownerToken,
          json: { origin: "https://media.example.test" },
        })
      ).json(),
    );
    expect(dup).toEqual({
      origin: "https://media.example.test",
      added: false,
      trustedOrigins: ["https://media.example.test"],
    });

    // Non-default ports and LAN IPv4 addresses are allowed as exact HTTPS origins.
    const lan = TrustedOriginAdded.parse(
      await (
        await t.api("/api/org/trusted-origins", {
          method: "POST",
          bearer: ownerToken,
          json: { origin: "https://192.168.1.40:8443" },
        })
      ).json(),
    );
    expect(lan.trustedOrigins).toEqual(["https://media.example.test", "https://192.168.1.40:8443"]);

    const csp = await cspOf();
    const expected = "https://media.example.test https://192.168.1.40:8443";
    expect(directive(csp, "img-src")).toEndWith(` ${expected}`);
    expect(directive(csp, "media-src")).toEndWith(` ${expected}`);
    expect(directive(csp, "connect-src")).toBe(`http://content.test ${expected}`);
    expect(directive(csp, "default-src")).toBe("http://content.test");
    expect(directive(csp, "script-src")).toBe("http://content.test 'unsafe-inline' 'wasm-unsafe-eval'");
    expect(directive(csp, "style-src")).toBe("http://content.test 'unsafe-inline'");
    expect(directive(csp, "font-src")).toBe("http://content.test");
    expect(csp).toContain("sandbox allow-scripts");
    expect(csp).not.toContain("allow-same-origin");

    // Public /api/meta still does not expose trustedOrigins.
    expect(JSON.stringify(await (await t.api("/api/meta")).json())).not.toContain("media.example.test");

    // Unrelated org settings updates preserve trustedOrigins, and PATCH /api/org cannot overwrite them.
    expect(
      (
        await t.api("/api/org", {
          method: "PATCH",
          cookie: ownerCookie,
          json: {
            name: "Renamed",
            settings: { defaultVisibility: "me", trustedOrigins: ["https://evil.test"] },
          },
        })
      ).status,
    ).toBe(200);
    const afterPatch = OrgInfo.parse(await (await t.api("/api/org", { cookie: ownerCookie })).json());
    expect(afterPatch.name).toBe("Renamed");
    expect(afterPatch.settings.defaultVisibility).toBe("me");
    expect(afterPatch.settings.trustedOrigins).toEqual([
      "https://media.example.test",
      "https://192.168.1.40:8443",
    ]);

    // Removing an origin updates CSP immediately and preserves other org settings.
    const removed = TrustedOriginRemoved.parse(
      await (
        await t.api("/api/org/trusted-origins", {
          method: "DELETE",
          bearer: ownerToken,
          json: { origin: "https://MEDIA.Example.Test:443" },
        })
      ).json(),
    );
    expect(removed).toEqual({
      origin: "https://media.example.test",
      removed: true,
      trustedOrigins: ["https://192.168.1.40:8443"],
    });
    const afterRemove = OrgInfo.parse(await (await t.api("/api/org", { cookie: ownerCookie })).json());
    expect(afterRemove.settings.defaultVisibility).toBe("me");
    expect(directive(await cspOf(), "connect-src")).toBe("http://content.test https://192.168.1.40:8443");

    // Clean up remaining origin and defaultVisibility.
    const removedLan = TrustedOriginRemoved.parse(
      await (
        await t.api("/api/org/trusted-origins", {
          method: "DELETE",
          cookie: ownerCookie,
          json: { origin: "https://192.168.1.40:8443" },
        })
      ).json(),
    );
    expect(removedLan).toEqual({ origin: "https://192.168.1.40:8443", removed: true, trustedOrigins: [] });
    const removedAgain = TrustedOriginRemoved.parse(
      await (
        await t.api("/api/org/trusted-origins", {
          method: "DELETE",
          cookie: ownerCookie,
          json: { origin: "https://192.168.1.40:8443" },
        })
      ).json(),
    );
    expect(removedAgain.removed).toBe(false);
    await t.api("/api/org", {
      method: "PATCH",
      cookie: ownerCookie,
      json: { settings: { defaultVisibility: "org" } },
    });
  });

  test("authorization on HTTP API and hosted MCP respects admin/owner roles and scopes", async () => {
    const member = await makeAccount(t, orgId, "member");
    const admin = await makeAccount(t, orgId, "admin");
    const orgTok = (await (
      await t.api("/api/tokens", {
        method: "POST",
        cookie: ownerCookie,
        json: { name: "CI", scopes: ["read", "manage", "org"] },
      })
    ).json()) as { token: string };

    // Anonymous gets 401; members and org tokens get 403 on all HTTP endpoints.
    expect((await t.api("/api/org/trusted-origins")).status).toBe(401);
    for (const auth of [{ cookie: member.cookie }, { bearer: member.token }, { bearer: orgTok.token }]) {
      expect((await t.api("/api/org/trusted-origins", auth)).status).toBe(403);
      expect(
        (
          await t.api("/api/org/trusted-origins", {
            method: "POST",
            ...auth,
            json: { origin: "https://blocked.example.test" },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await t.api("/api/org/trusted-origins", {
            method: "DELETE",
            ...auth,
            json: { origin: "https://blocked.example.test" },
          })
        ).status,
      ).toBe(403);
    }

    // Hosted MCP with admin CLI token (has read + manage): list, add, remove all work.
    const addedRes = await mcpCall(admin.token, "artifacts_trusted_origins_add", {
      origin: "https://GALLERY.Example.Test:443",
    });
    expect(addedRes.status).toBe(200);
    const addedJson = JSON.parse(
      ((await addedRes.json()) as { result: { content: { text: string }[] } }).result.content[0]
        ?.text as string,
    );
    expect(addedJson).toEqual({
      origin: "https://gallery.example.test",
      added: true,
      trustedOrigins: ["https://gallery.example.test"],
    });

    const listRes = await mcpCall(admin.token, "artifacts_trusted_origins_list");
    expect(listRes.status).toBe(200);
    const listJson = JSON.parse(
      ((await listRes.json()) as { result: { content: { text: string }[] } }).result.content[0]
        ?.text as string,
    );
    expect(listJson).toEqual({ trustedOrigins: ["https://gallery.example.test"] });

    // Invalid origin on hosted MCP returns tool error.
    const badMcp = await mcpCall(admin.token, "artifacts_trusted_origins_add", {
      origin: "https://*.example.test",
    });
    expect(badMcp.status).toBe(200);
    expect(((await badMcp.json()) as { result: { isError?: boolean } }).result.isError).toBe(true);

    // Ordinary OAuth token for owner (no manage scope): can list (read), cannot add or remove (403 insufficient_scope).
    const ownerOAuth = await oauthToken(ownerCookie);
    const oauthList = await mcpCall(ownerOAuth, "artifacts_trusted_origins_list");
    expect(oauthList.status).toBe(200);
    const oauthAdd = await mcpCall(ownerOAuth, "artifacts_trusted_origins_add", {
      origin: "https://oauth-blocked.example.test",
    });
    expect(oauthAdd.status).toBe(403);
    expect(oauthAdd.headers.get("www-authenticate")).toContain('scope="manage"');
    const oauthRemove = await mcpCall(ownerOAuth, "artifacts_trusted_origins_remove", {
      origin: "https://gallery.example.test",
    });
    expect(oauthRemove.status).toBe(403);

    // Member OAuth token and member CLI token and orgToken cannot list, add, or remove via hosted MCP.
    const memberOAuth = await oauthToken(member.cookie);
    const memberOAuthList = await mcpCall(memberOAuth, "artifacts_trusted_origins_list");
    expect(((await memberOAuthList.json()) as { result: { isError?: boolean } }).result.isError).toBe(true);
    for (const bearer of [member.token, orgTok.token]) {
      for (const tool of [
        "artifacts_trusted_origins_list",
        "artifacts_trusted_origins_add",
        "artifacts_trusted_origins_remove",
      ]) {
        const res = await mcpCall(bearer, tool, { origin: "https://gallery.example.test" });
        expect(((await res.json()) as { result: { isError?: boolean } }).result.isError).toBe(true);
      }
    }

    // Admin CLI token downgraded to read-only scope: can list, cannot add/remove on HTTP or hosted MCP.
    await t.server.db
      .update(tokens)
      .set({ scopes: ["read"] })
      .where(eq(tokens.personId, admin.id));
    expect((await t.api("/api/org/trusted-origins", { bearer: admin.token })).status).toBe(200);
    expect(
      (
        await t.api("/api/org/trusted-origins", {
          method: "POST",
          bearer: admin.token,
          json: { origin: "https://no-manage.example.test" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await mcpCall(admin.token, "artifacts_trusted_origins_remove", {
          origin: "https://gallery.example.test",
        })
      ).status,
    ).toBe(403);

    // Owner CLI token removes it cleanly via hosted MCP.
    const removedRes = await mcpCall(ownerToken, "artifacts_trusted_origins_remove", {
      origin: "https://gallery.example.test",
    });
    expect(removedRes.status).toBe(200);
    const removedJson = JSON.parse(
      ((await removedRes.json()) as { result: { content: { text: string }[] } }).result.content[0]
        ?.text as string,
    );
    expect(removedJson).toEqual({
      origin: "https://gallery.example.test",
      removed: true,
      trustedOrigins: [],
    });
  });
});
