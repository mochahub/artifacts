import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startTestServer, type TestServer } from "./helpers.ts";

/**
 * 01: every route is registered with an action, or sits on this list of public routes. Adding a
 * public route means adding it here, on purpose.
 */
const PUBLIC_ROUTES = [
  "POST /api/setup",
  "POST /api/recover",
  "POST /api/auth/password",
  "GET /api/reset/:token",
  "POST /api/reset/:token",
  "POST /api/device/start",
  "POST /api/device/poll",
  "POST /api/auth/passkey/options",
  "POST /api/auth/passkey/verify",
  "GET /api/auth/google/start",
  "GET /api/auth/google/callback",

  "GET /api/images/:file",
  "GET /api/invites/:token",
  "POST /api/invites/:token/accept",
  "GET /api/s/:token",
  "GET /api/s/:token/cover",
  "POST /api/s/:token/guest",
  "GET /api/oauth/authorize",
  "POST /api/oauth/token",
  "POST /api/oauth/revoke",
  "POST /api/oauth/register",
  "GET /.well-known/oauth-protected-resource/api/mcp",
  "GET /.well-known/oauth-protected-resource",
  "GET /.well-known/oauth-authorization-server",
].sort();

describe("the route list", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(() => t.stop());

  test("public routes are exactly the allowlist", () => {
    const open = t.server.routes
      .filter((route) => "public" in route.guard)
      .map((route) => `${route.method} ${route.path}`)
      .sort();
    expect(open).toEqual(PUBLIC_ROUTES);
  });

  test("every other route names an action", () => {
    for (const route of t.server.routes) {
      if (!("public" in route.guard)) expect(route.guard.action).toBeString();
    }
  });
});
