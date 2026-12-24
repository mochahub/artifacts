import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DevicePollResult, DeviceStarted, Me, SessionRow } from "@artifacts/schema";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { POLL_INTERVAL_S } from "../../src/api/device.ts";
import { RateLimits } from "../../src/auth/rate-limit.ts";
import { endSignIns } from "../../src/auth/revoke.ts";
import { sha256 } from "../../src/auth/secrets.ts";
import { RECENT_AUTH_MS, SESSION_DAYS } from "../../src/auth/sessions.ts";
import {
  deviceCodes,
  invites,
  org,
  passkeys as passkeyRows,
  passwords,
  sessions,
  tokens,
} from "../../src/db/schema.ts";
import { MIN_CLI_VERSION } from "../../src/version.ts";
import { softAuthenticator } from "../authenticator.ts";
import {
  acceptInvite,
  addPasskey,
  claim,
  cookieOf,
  code as error,
  heldRequest,
  invite,
  inviteSecret,
  json,
  ORIGIN,
  OWNER,
  orgToken,
  PASSWORD,
  passkeySignIn,
  recover,
  rowLockWaiters,
  SETUP_TOKEN,
  signIn,
  startTestServer,
  type TestServer,
  testClock,
} from "../helpers.ts";
import { published } from "../publish-helper.ts";

const DAY_MS = 24 * 3600_000;
const setupBody = { setupToken: SETUP_TOKEN, orgName: "Mochahub", clientName: "Mac", ...OWNER };

describe("setup mode", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(() => t.stop());

  test("every API but health, meta and setup answers 503", async () => {
    for (const [path, method] of [
      ["/api/me", "GET"],
      ["/api/auth/password", "POST"],
      ["/api/recover", "POST"],
      ["/api/device/start", "POST"],
      ["/api/nothing", "GET"],
    ] as const) {
      const response = await t.api(path, { method });
      expect(response.status).toBe(503);
      expect(await error(response)).toBe("setup_mode");
    }
    expect((await t.api("/api/health")).status).toBe(200);
    expect((await t.api("/api/meta")).status).toBe(200);
  });

  test("a wrong token is refused", async () => {
    const response = await t.api("/api/setup", { method: "POST", json: { ...setupBody, setupToken: "no" } });
    expect(response.status).toBe(403);
  });

  test("a short password is refused", async () => {
    const response = await t.api("/api/setup", { method: "POST", json: { ...setupBody, password: "short" } });
    expect(response.status).toBe(400);
  });

  test("two claims at once make one organization", async () => {
    const results = await Promise.all(
      [0, 1, 2].map(() => t.api("/api/setup", { method: "POST", json: setupBody })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await t.server.db.select().from(org)).toHaveLength(1);
    const [row] = await t.server.db.select().from(org);
    expect(row?.homeDomain).toBe("viewer.test");
    expect(row?.pseudonymKey).toHaveLength(32);
    // No route shows a CLI token's scopes.
    const [token] = await t.server.db.select().from(tokens);
    expect(token?.scopes).toEqual(["publish", "comment", "read", "manage", "data", "edit"]);
  });

  test("setup runs once", async () => {
    expect((await t.api("/api/setup", { method: "POST", json: setupBody })).status).toBe(409);
  });

  test("once set up, the token is never checked, so guesses learn nothing", async () => {
    const wrong = await t.api("/api/setup", { method: "POST", json: { ...setupBody, setupToken: "no" } });
    expect(wrong.status).toBe(409);
  });
});

describe("setup mode guesses", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(() => t.stop());

  test("wrong tokens are limited to 20 per IP per hour", async () => {
    const guess = () => t.api("/api/setup", { method: "POST", json: { ...setupBody, setupToken: "no" } });
    for (let i = 0; i < 20; i++) expect((await guess()).status).toBe(403);
    expect((await guess()).status).toBe(429);
    t.clock.advance(3601_000);
    expect((await guess()).status).toBe(403);
  });
});

describe("signing in", () => {
  let t: TestServer;
  let owner: { person: { id: string }; token: string };
  beforeAll(async () => {
    t = await startTestServer();
    owner = await claim(t);
  });
  afterAll(() => t.stop());

  test("a token works, and the owner sees themselves", async () => {
    const response = await t.api("/api/me", { bearer: owner.token });
    expect(Me.parse(await response.json())).toMatchObject({
      person: { email: OWNER.email, role: "owner" },
      org: { name: "Mochahub" },
      recentAuth: false,
    });
  });

  test("a bad token fails, and doesn't fall through to a cookie", async () => {
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    expect((await t.api("/api/me", { bearer: "art_nope", cookie })).status).toBe(401);
  });

  test("an unknown API path is a JSON 404, not the viewer", async () => {
    const response = await t.api("/api/nope");
    expect(response.status).toBe(404);
    expect(await error(response)).toBe("not_found");
  });

  test("no caller gets 401", async () => {
    expect(await error(await t.api("/api/me"))).toBe("unauthenticated");
  });

  test("the session cookie has the flags in 04, on any case of email", async () => {
    const response = await t.api("/api/auth/password", {
      method: "POST",
      json: { email: OWNER.email.toUpperCase(), password: OWNER.password },
    });
    expect(response.status).toBe(200);
    const cookie = response.headers.getSetCookie()[0] ?? "";
    expect(cookie).toContain("art_session=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Max-Age=2592000");
    // viewer.test is plain http in tests, where a Secure cookie would be dropped.
    expect(cookie).not.toContain("Secure");
    expect(cookie).not.toContain("Domain");
  });

  test("an https viewer origin gets a Secure cookie", async () => {
    const response = await t.api("/api/auth/password", {
      method: "POST",
      headers: { Host: "art.example.org" },
      json: { email: OWNER.email, password: OWNER.password },
    });
    expect(response.headers.getSetCookie()[0]).toContain("Secure");
  });

  test("the stored session holds only a hash", async () => {
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    const secret = cookie.split("=")[1] as string;
    const rows = await t.server.db
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, sha256(secret)));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(secret);
  });

  test("CSRF: a cookie needs a viewer Origin", async () => {
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    const missing = await fetch(
      new Request(`http://127.0.0.1:${t.server.ports.viewer}/api/auth/logout`, {
        method: "POST",
        headers: { Host: "viewer.test", Cookie: cookie },
      }),
    );
    expect(await error(missing)).toBe("csrf");
    const evil = await t.api("/api/auth/logout", {
      method: "POST",
      cookie,
      headers: { Origin: "http://evil.test" },
    });
    expect(evil.status).toBe(403);
    expect((await t.api("/api/me", { cookie })).status).toBe(200);
  });

  test("CSRF: only a Bearer token skips the Origin check, not any Authorization header", async () => {
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    const raw = (headers: Record<string, string>) =>
      fetch(`http://127.0.0.1:${t.server.ports.viewer}/api/auth/logout`, {
        method: "POST",
        headers: { Host: "viewer.test", Cookie: cookie, ...headers },
      });
    // The server would still read the cookie here, so the header can't be a way round the check.
    expect(await error(await raw({ Authorization: "Basic eDp4" }))).toBe("csrf");
    expect(await error(await raw({ Authorization: "bearer lowercase", Origin: "http://evil.test" }))).toBe(
      "csrf",
    );
    expect((await t.api("/api/me", { cookie })).status).toBe(200);
    // A real token needs no Origin: it carries no cookie, so it reaches the route (which wants a browser).
    const bearer = await fetch(`http://127.0.0.1:${t.server.ports.viewer}/api/auth/reauth`, {
      method: "POST",
      headers: {
        Host: "viewer.test",
        Authorization: `Bearer ${owner.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ password: OWNER.password }),
    });
    expect(await error(bearer)).toBe("forbidden");
  });

  test("CSRF: a write with a cookie can't be a form, even one on the viewer's own pages", async () => {
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    const send = (type: string | undefined, body: string | undefined, method = "POST", path = "/api/teams") =>
      t.api(path, { method, cookie, headers: type ? { "Content-Type": type } : {}, body });
    const team = JSON.stringify({ name: "Made by a form" });
    for (const type of [
      "text/plain",
      "Text/Plain; charset=utf-8",
      "application/x-www-form-urlencoded",
      "multipart/form-data; boundary=x",
    ])
      expect(await error(await send(type, team))).toBe("csrf");
    expect((await send("application/json", team)).status).toBe(200);
    // A write with nothing to say, as logout, archive and resolve send it.
    expect((await send(undefined, undefined, "POST", "/api/auth/logout")).status).toBe(200);
  });

  test("CSRF: a browser on another site can't sign someone in", async () => {
    const response = await t.api("/api/auth/password", {
      method: "POST",
      headers: { Origin: "http://evil.test" },
      json: { email: OWNER.email, password: OWNER.password },
    });
    expect(await error(response)).toBe("csrf");
  });

  test("an old CLI is told to upgrade", async () => {
    const response = await t.api("/api/meta", { headers: { "Artifacts-CLI": "0.0.1" } });
    expect(response.status).toBe(426);
    expect(((await response.json()) as { error: { details: unknown } }).error.details).toEqual({
      minVersion: MIN_CLI_VERSION,
    });
  });

  test("logout ends this session, and a CLI token can end itself", async () => {
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    expect((await t.api("/api/auth/logout", { method: "POST", cookie })).status).toBe(200);
    expect((await t.api("/api/me", { cookie })).status).toBe(401);

    const fresh = await signIn(t, OWNER.email, OWNER.password);
    const { token } = await freshToken(t, fresh);
    expect((await t.api("/api/auth/logout", { method: "POST", bearer: token })).status).toBe(200);
    expect((await t.api("/api/me", { bearer: token })).status).toBe(401);
  });

  test("sessions slide, then expire", async () => {
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    t.clock.advance((SESSION_DAYS - 1) * DAY_MS);
    expect((await t.api("/api/me", { cookie })).status).toBe(200);
    t.clock.advance((SESSION_DAYS - 1) * DAY_MS);
    expect((await t.api("/api/me", { cookie })).status).toBe(200);
    t.clock.advance((SESSION_DAYS + 1) * DAY_MS);
    expect((await t.api("/api/me", { cookie })).status).toBe(401);
  });

  test("sessions and CLI tokens are listed and can be ended", async () => {
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    const list = z.array(SessionRow).parse(await (await t.api("/api/me/sessions", { cookie })).json());
    expect(list.filter((row) => row.current)).toHaveLength(1);
    const cli = list.find((row) => row.kind === "cli");
    expect(cli).toBeDefined();
    expect((await t.api("/api/me/sessions", { bearer: owner.token })).status).toBe(403);
    expect(
      (await t.api("/api/me/sessions/00000000-0000-7000-8000-000000000000", { method: "DELETE", cookie }))
        .status,
    ).toBe(404);
    expect((await t.api(`/api/me/sessions/${cli?.id}`, { method: "DELETE", cookie })).status).toBe(200);
    expect((await t.api("/api/me", { bearer: owner.token })).status).toBe(401);
    owner = await freshToken(t, cookie);
  });

  test("a stale session must re-authenticate to change a password, and the change ends other sessions", async () => {
    const other = await signIn(t, OWNER.email, OWNER.password);
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    t.clock.advance(RECENT_AUTH_MS + 60_000);
    const stale = await t.api("/api/me/password", {
      method: "POST",
      cookie,
      json: { password: "a new long password" },
    });
    expect(await error(stale)).toBe("recent_auth_required");
    const wrong = await t.api("/api/auth/reauth", {
      method: "POST",
      cookie,
      json: { password: "wrong one" },
    });
    expect(wrong.status).toBe(401);
    expect(
      (await t.api("/api/auth/reauth", { method: "POST", cookie, json: { password: OWNER.password } }))
        .status,
    ).toBe(200);
    const ok = await t.api("/api/me/password", {
      method: "POST",
      cookie,
      json: { password: "a new long password" },
    });
    expect(ok.status).toBe(200);
    expect((await t.api("/api/me", { cookie: other })).status).toBe(401);
    expect((await t.api("/api/me", { cookie })).status).toBe(200);
    await t.api("/api/me/password", { method: "POST", cookie, json: { password: OWNER.password } });
  });
});

/** Device approval, to mint a token after a test revoked the first one. */
async function freshToken(t: TestServer, cookie: string) {
  const started = DeviceStarted.parse(
    await (await t.api("/api/device/start", { method: "POST", json: { clientName: "Mac" } })).json(),
  );
  await t.api(`/api/device/${started.userCode}/approve`, { method: "POST", cookie });
  const poll = await t.api("/api/device/poll", { method: "POST", json: { deviceCode: started.deviceCode } });
  const result = DevicePollResult.parse(await poll.json());
  if (result.status !== "approved") throw new Error("not approved");
  t.clock.advance(POLL_INTERVAL_S * 1000 + 1000);
  return { person: result.person, token: result.token };
}

describe("rate limits", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
    await claim(t);
  });
  afterAll(() => t.stop());

  const attempt = (password: string) =>
    t.api("/api/auth/password", { method: "POST", json: { email: OWNER.email, password } });

  test("five failures, then one attempt a minute, doubling; success clears it", async () => {
    for (let i = 0; i < 5; i++) expect((await attempt("wrong password")).status).toBe(401);
    const blocked = await attempt(OWNER.password);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    t.clock.advance(61_000);
    expect((await attempt("wrong password")).status).toBe(401);
    t.clock.advance(61_000);
    expect((await attempt(OWNER.password)).status).toBe(429);
    t.clock.advance(61_000);
    expect((await attempt(OWNER.password)).status).toBe(200);
    expect((await attempt(OWNER.password)).status).toBe(200);
  });

  test("thirty attempts per IP per 15 minutes", async () => {
    t.clock.advance(16 * 60_000);
    const body = (i: number) => ({ email: `x${i}@example.com`, password: "wrong password" });
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) {
      statuses.push((await t.api("/api/auth/password", { method: "POST", json: body(i) })).status);
    }
    expect(statuses.filter((s) => s === 401)).toHaveLength(30);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe("rate limit memory and input bounds", () => {
  // Past 50,000 keys the oldest are dropped to bound memory; a flood of random keys mustn't take
  // every recent limit with it.
  test("a flood of random keys doesn't wipe a recent IP limit", () => {
    const limits = new RateLimits(testClock());
    for (let i = 0; i < 45_000; i++) limits.hit(`ip:${i}`, 5, 3600_000);
    limits.hit("ip:attacker", 1, 3600_000);
    for (let i = 45_000; i < 55_000; i++) limits.hit(`ip:${i}`, 5, 3600_000);
    expect(() => limits.hit("ip:attacker", 1, 3600_000)).toThrow("Too many attempts");
  });

  test("a flood of random addresses doesn't wipe an account's recent failures", () => {
    const limits = new RateLimits(testClock());
    for (let i = 0; i < 45_000; i++) limits.passwordFailed(`guess${i}@example.com`);
    for (let i = 0; i < 5; i++) limits.passwordFailed(OWNER.email);
    for (let i = 45_000; i < 55_000; i++) limits.passwordFailed(`guess${i}@example.com`);
    expect(() => limits.checkPassword(OWNER.email, "ip")).toThrow("Too many attempts");
  });

  const failureKeys = (limits: RateLimits) =>
    (limits as unknown as { accountFailures: Map<string, number[]> }).accountFailures;

  test("what a failed sign-in keeps is the same small size for any address", () => {
    const limits = new RateLimits(testClock());
    for (let i = 0; i < 1_000; i++) limits.passwordFailed(`${String(i).padStart(242, "a")}@example.com`);
    const keys = [...failureKeys(limits).keys()];
    expect(keys).toHaveLength(1_000);
    expect(keys.reduce((sum, key) => sum + key.length, 0)).toBe(64 * 1_000);
  });

  test("failures past their window are let go without waiting for the map to fill", () => {
    const clock = testClock();
    const limits = new RateLimits(clock);
    for (let i = 0; i < 100; i++) limits.passwordFailed(`old${i}@example.com`);
    clock.advance(3 * 3600_000);
    limits.passwordFailed("new@example.com");
    expect(failureKeys(limits).size).toBe(1);
  });

  test("an address longer than 254 characters is refused before it is counted", async () => {
    const t = await startTestServer();
    try {
      await claim(t);
      const email = `${"a".repeat(288)}@example.com`;
      const response = await t.api("/api/auth/password", {
        method: "POST",
        json: { email, password: "wrong password" },
      });
      expect(response.status).toBe(400);
      expect(failureKeys(t.server.deps.limits).size).toBe(0);
    } finally {
      await t.stop();
    }
  });

  test("an oversized password is refused without counting against the account", async () => {
    const t = await startTestServer();
    try {
      await claim(t);
      const attempt = (password: string) =>
        t.api("/api/auth/password", { method: "POST", json: { email: OWNER.email, password } });
      for (let i = 0; i < 8; i++) expect((await attempt("x".repeat(257))).status).toBe(401);
      expect((await attempt(OWNER.password)).status).toBe(200);
      const cookie = await signIn(t, OWNER.email, OWNER.password);
      const reauth = await t.api("/api/auth/reauth", {
        method: "POST",
        cookie,
        json: { password: "x".repeat(100_000) },
      });
      expect(reauth.status).toBe(401);
    } finally {
      await t.stop();
    }
  });
});

describe("the device flow", () => {
  let t: TestServer;
  let cookie: string;
  beforeAll(async () => {
    t = await startTestServer();
    await claim(t);
    cookie = await signIn(t, OWNER.email, OWNER.password);
  });
  afterAll(() => t.stop());

  const start = async () =>
    DeviceStarted.parse(
      await (
        await t.api("/api/device/start", {
          method: "POST",
          headers: { "User-Agent": "artifacts/0.1" },
          json: { clientName: "Sam's MacBook Pro", agent: "Claude Code" },
        })
      ).json(),
    );
  const poll = (deviceCode: string) => {
    t.clock.advance(POLL_INTERVAL_S * 1000 + 1);
    return t.api("/api/device/poll", { method: "POST", json: { deviceCode } });
  };

  test("start, approve, then one poll collects the token", async () => {
    const started = await start();
    expect(started.userCode).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    expect(started.verificationUrl).toBe("http://viewer.test/device");
    expect(started.verificationUrl).not.toContain(started.userCode);
    expect(((await (await poll(started.deviceCode)).json()) as { status: string }).status).toBe("pending");

    const details = await t.api(`/api/device/${started.userCode.toLowerCase().replace("-", "")}`, { cookie });
    expect(await details.json()).toMatchObject({
      clientName: "Sam's MacBook Pro",
      agent: "Claude Code",
      userAgent: "artifacts/0.1",
    });

    expect((await t.api(`/api/device/${started.userCode}/approve`, { method: "POST", cookie })).status).toBe(
      200,
    );
    const result = DevicePollResult.parse(await (await poll(started.deviceCode)).json());
    expect(result.status).toBe("approved");
    if (result.status === "approved") {
      expect((await t.api("/api/me", { bearer: result.token })).status).toBe(200);
      // No route shows a CLI token's scopes.
      const [row] = await t.server.db
        .select()
        .from(tokens)
        .where(eq(tokens.tokenHash, sha256(result.token)));
      expect(row?.scopes).toEqual(["publish", "comment", "read", "manage", "data", "edit"]);
    }
    expect((await poll(started.deviceCode)).status).toBe(410);
  });

  test("polling faster than the interval gets 429", async () => {
    const { deviceCode } = await start();
    await poll(deviceCode);
    const fast = await t.api("/api/device/poll", { method: "POST", json: { deviceCode } });
    expect(fast.status).toBe(429);
  });

  test("the details and approval need a signed-in browser", async () => {
    const { userCode } = await start();
    expect((await t.api(`/api/device/${userCode}`)).status).toBe(401);
    expect((await t.api(`/api/device/${userCode}/approve`, { method: "POST" })).status).toBe(401);
    const { token } = await (async () => {
      const s = await start();
      await t.api(`/api/device/${s.userCode}/approve`, { method: "POST", cookie });
      return DevicePollResult.parse(await (await poll(s.deviceCode)).json()) as { token: string };
    })();
    expect((await t.api(`/api/device/${userCode}/approve`, { method: "POST", bearer: token })).status).toBe(
      403,
    );
    expect((await t.api("/api/device/BBBB-BBBB", { cookie })).status).toBe(404);
  });

  test("approving needs a recent sign-in", async () => {
    const { userCode } = await start();
    t.clock.advance(RECENT_AUTH_MS + 60_000);
    const stale = await t.api(`/api/device/${userCode}/approve`, { method: "POST", cookie });
    expect(await error(stale)).toBe("recent_auth_required");
    await t.api("/api/auth/reauth", { method: "POST", cookie, json: { password: OWNER.password } });
  });

  test("deny ends it", async () => {
    const { userCode, deviceCode } = await start();
    expect((await t.api(`/api/device/${userCode}/deny`, { method: "POST", cookie })).status).toBe(200);
    expect(((await (await poll(deviceCode)).json()) as { status: string }).status).toBe("denied");
    expect((await t.api(`/api/device/${userCode}/approve`, { method: "POST", cookie })).status).toBe(404);
  });

  test("codes expire after 10 minutes", async () => {
    const { userCode, deviceCode } = await start();
    t.clock.advance(601_000);
    expect((await poll(deviceCode)).status).toBe(410);
    expect((await t.api(`/api/device/${userCode}`, { cookie })).status).toBe(404);
  });

  test("only a hash of a device code is stored", async () => {
    const { deviceCode } = await start();
    const rows = await t.server.db.select().from(deviceCodes);
    expect(rows.some((row) => row.deviceCodeHash === sha256(deviceCode))).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(deviceCode);
  });

  test("start is limited to 10 per IP per hour", async () => {
    t.clock.advance(3601_000);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await t.api("/api/device/start", { method: "POST", json: { clientName: "x" } })).status);
    }
    expect(statuses).toEqual([...Array(10).fill(200), 429]);
  });
});

describe("recovery and reset", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
    await claim(t);
  });
  afterAll(() => t.stop());

  const ask = (json: unknown) => t.api("/api/recover", { method: "POST", json });

  test("the setup token issues a one-hour, one-use reset link for an owner", async () => {
    expect((await ask({ setupToken: "wrong", email: OWNER.email })).status).toBe(403);
    expect((await ask({ setupToken: SETUP_TOKEN, email: "nobody@example.com" })).status).toBe(404);
    const { resetUrl } = (await (await ask({ setupToken: SETUP_TOKEN, email: OWNER.email })).json()) as {
      resetUrl: string;
    };
    const token = resetUrl.split("/reset/")[1] as string;
    expect(resetUrl.startsWith("http://viewer.test/reset/")).toBe(true);

    expect(await (await t.api(`/api/reset/${token}`)).json()).toEqual({ email: OWNER.email });
    const old = await signIn(t, OWNER.email, OWNER.password);
    const reset = await t.api(`/api/reset/${token}`, {
      method: "POST",
      json: { password: "my new long password" },
    });
    expect(reset.status).toBe(200);
    const fresh = cookieOf(reset);
    expect((await t.api("/api/me", { cookie: fresh })).status).toBe(200);
    expect((await t.api("/api/me", { cookie: old })).status).toBe(401);
    expect((await t.api(`/api/reset/${token}`)).status).toBe(410);
    expect(
      (await t.api(`/api/reset/${token}`, { method: "POST", json: { password: "another long password" } }))
        .status,
    ).toBe(410);
    await signIn(t, OWNER.email, "my new long password");
  });

  test("an expired link answers 410", async () => {
    const token = await recover(t);
    t.clock.advance(3601_000);
    expect((await t.api(`/api/reset/${token}`)).status).toBe(410);
  });

  test("recovery is limited to 5 per hour", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await ask({ setupToken: "x", email: OWNER.email })).status);
    expect(statuses.slice(0, 5).every((status) => status === 403)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe("reset links after a password is set", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
    await claim(t);
  });
  afterAll(() => t.stop());

  test("using one link retires the person's other unused links", async () => {
    const [first, second] = [await recover(t), await recover(t)];
    const reset = await t.api(`/api/reset/${first}`, {
      method: "POST",
      json: { password: "a freshly reset password" },
    });
    expect(reset.status).toBe(200);
    expect((await t.api(`/api/reset/${second}`)).status).toBe(410);
  });

  test("so does changing the password while signed in", async () => {
    const cookie = await signIn(t, OWNER.email, "a freshly reset password");
    const pending = await recover(t);
    const changed = await t.api("/api/me/password", {
      method: "POST",
      cookie,
      json: { password: "yet another long password" },
    });
    expect(changed.status).toBe(200);
    expect((await t.api(`/api/reset/${pending}`)).status).toBe(410);
  });
});

describe("what a reset ends", () => {
  let t: TestServer;
  let cliToken: string;
  const key = softAuthenticator();

  beforeAll(async () => {
    t = await startTestServer();
    cliToken = (await claim(t)).token;
  });
  afterAll(() => t.stop());

  const register = async (cookie: string) => expect((await addPasskey(t, cookie, key)).status).toBe(200);
  const passkeys = async (cookie: string) =>
    ((await (await t.api("/api/me/passkeys", { cookie })).json()) as { passkeys: unknown[] }).passkeys;

  test("a password change by a signed-in person leaves their CLI token and passkeys alone", async () => {
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    await register(cookie);
    const changed = await t.api("/api/me/password", {
      method: "POST",
      cookie,
      json: { password: "a changed long password" },
    });
    expect(changed.status).toBe(200);
    expect((await t.api("/api/me", { bearer: cliToken })).status).toBe(200);
    expect(await passkeys(cookie)).toHaveLength(1);
    expect((await passkeySignIn(t, key)).status).toBe(200);
  });

  test("a reset ends the person's CLI tokens, but not an organization token", async () => {
    const cookie = await signIn(t, OWNER.email, "a changed long password");
    const org = await orgToken(t, cookie);
    expect((await t.api("/api/me", { bearer: cliToken })).status).toBe(200);
    expect((await t.api("/api/projects", { bearer: org.token })).status).toBe(200);

    const reset = await t.api(`/api/reset/${await recover(t)}`, {
      method: "POST",
      json: { password: "a reset long password" },
    });
    expect(reset.status).toBe(200);
    expect((await t.api("/api/me", { bearer: cliToken })).status).toBe(401);
    expect((await t.api("/api/projects", { bearer: org.token })).status).toBe(200);
  });

  test("a reset ends the invites and reset links the person issued, and a CLI sign-in nobody collected", async () => {
    const cookie = await signIn(t, OWNER.email, "a reset long password");
    const join = await invite(t, { cookie }, "invited@example.com", "admin");
    const { person } = await acceptInvite(t, await invite(t, { cookie }, "colleague@example.com"));
    const link = await json<{ url: string }>(
      await t.api(`/api/people/${person.id}/reset-link`, { method: "POST", cookie }),
    );
    const resetUrl = `/api/reset/${link.url.split("/reset/")[1]}`;
    const start = async () =>
      json<{ deviceCode: string; userCode: string }>(
        await t.api("/api/device/start", { method: "POST", json: { clientName: "laptop" } }),
      );
    const poll = (deviceCode: string) => t.api("/api/device/poll", { method: "POST", json: { deviceCode } });
    const [approved, waiting] = [await start(), await start()];
    expect((await t.api(`/api/device/${approved.userCode}/approve`, { method: "POST", cookie })).status).toBe(
      200,
    );
    expect((await t.api(`/api/invites/${inviteSecret(join)}`)).status).toBe(200);
    expect((await t.api(resetUrl)).status).toBe(200);

    const reset = await t.api(`/api/reset/${await recover(t)}`, {
      method: "POST",
      json: { password: "a reset long password" },
    });
    expect(reset.status).toBe(200);
    expect((await t.api(`/api/invites/${inviteSecret(join)}`)).status).toBe(410);
    expect((await t.api(resetUrl)).status).toBe(410);
    expect(await json(await poll(approved.deviceCode))).toEqual({ status: "denied" });
    // Someone else's sign-in, or one nobody approved, carries on.
    expect(await json(await poll(waiting.deviceCode))).toEqual({ status: "pending" });
  });

  test("a reset deletes the person's passkeys, so signing in with one fails", async () => {
    const cookie = await signIn(t, OWNER.email, "a reset long password");
    await register(cookie);
    expect(await passkeys(cookie)).toHaveLength(1);
    expect((await passkeySignIn(t, key)).status).toBe(200);

    const reset = await t.api(`/api/reset/${await recover(t)}`, {
      method: "POST",
      json: { password: "a second reset password" },
    });
    expect(reset.status).toBe(200);
    expect(await passkeys(cookieOf(reset))).toEqual([]);
    expect((await passkeySignIn(t, key)).status).toBe(401);
    expect((await t.api("/api/me", { cookie })).status).toBe(401);
  });
});

describe("guessing device codes", () => {
  let t: TestServer;
  let cookie: string;
  beforeAll(async () => {
    t = await startTestServer();
    await claim(t);
    cookie = await signIn(t, OWNER.email, OWNER.password);
  });
  afterAll(() => t.stop());

  test("a signed-in person gets 30 code lookups per 15 minutes, hits or misses", async () => {
    const lookup = (code: string) => t.api(`/api/device/${code}`, { cookie });
    for (let i = 0; i < 30; i++) expect((await lookup("BBBB-BBBB")).status).toBe(404);
    expect((await lookup("BBBB-BBBB")).status).toBe(429);
    const approve = await t.api("/api/device/BBBB-BBBB/approve", { method: "POST", cookie });
    expect(approve.status).toBe(429);
    t.clock.advance(15 * 60_000 + 1000);
    cookie = await signIn(t, OWNER.email, OWNER.password);
    expect((await lookup("BBBB-BBBB")).status).toBe(404);
  });
});

describe("a reset and the requests already open", () => {
  let t: TestServer;
  let owner: string;
  const queries: string[] = [];
  const key = softAuthenticator();
  let made = 0;
  let ownerToken: string;

  beforeAll(async () => {
    t = await startTestServer({}, { onQuery: (query) => queries.push(query) });
    ownerToken = (await claim(t)).token;
    owner = await signIn(t, OWNER.email, OWNER.password);
  });
  afterAll(() => t.stop());

  /** Someone who has just signed in. */
  const member = async (role = "member") => {
    const email = `member${++made}@example.com`;
    const { person, cookie } = await acceptInvite(t, await invite(t, { cookie: owner }, email, role));
    return { id: person.id, email, cookie };
  };
  const reset = async (personId: string, password: string) => {
    const { url } = await json<{ url: string }>(
      await t.api(`/api/people/${personId}/reset-link`, { method: "POST", cookie: owner }),
    );
    const done = await t.api(`/api/reset/${url.split("/reset/")[1]}`, { method: "POST", json: { password } });
    expect(done.status).toBe(200);
  };
  const signsIn = async (email: string, password: string) =>
    (await t.api("/api/auth/password", { method: "POST", json: { email, password } })).status;

  test("a password change still open when the reset lands changes nothing", async () => {
    const victim = await member();
    const held = await heldRequest(t, queries, "/api/me/password", {
      method: "POST",
      cookie: victim.cookie,
      json: { password: "a password set too late" },
    });
    await reset(victim.id, "the password after the reset");
    expect((await held.finish()).status).toBe(401);
    expect(await signsIn(victim.email, "the password after the reset")).toBe(200);
    expect(await signsIn(victim.email, "a password set too late")).toBe(401);
  });

  test("a passkey registration still open when the reset lands adds no passkey", async () => {
    const victim = await member();
    const options = await json<{ challengeId: string; challenge: string; rp: { id: string } }>(
      await t.api("/api/me/passkeys/options", { method: "POST", cookie: victim.cookie, json: {} }),
    );
    const held = await heldRequest(t, queries, "/api/me/passkeys/verify", {
      method: "POST",
      cookie: victim.cookie,
      json: { challengeId: options.challengeId, response: key.register(options, ORIGIN) },
    });
    await reset(victim.id, "the password after the reset");
    expect((await held.finish()).status).toBe(401);
    expect(await t.server.db.select().from(passkeyRows).where(eq(passkeyRows.personId, victim.id))).toEqual(
      [],
    );
  });

  test("a sign-in with the old password that finishes after the reset gets no session", async () => {
    const victim = await member();
    const signingIn = await t.server.db.transaction(async (tx) => {
      // The reset's own transaction, held open while the sign-in checks the old password.
      await tx.execute(sql`select id from people where id = ${victim.id} for no key update`);
      await tx.execute(sql`lock table sessions in share mode`);
      const pending = t.api("/api/auth/password", {
        method: "POST",
        json: { email: victim.email, password: PASSWORD },
      });
      await rowLockWaiters(tx);
      const hash = await Bun.password.hash("the password after the reset", { algorithm: "argon2id" });
      await tx.update(passwords).set({ hash }).where(eq(passwords.personId, victim.id));
      await endSignIns(tx, victim.id, t.clock.now());
      return { pending };
    });
    const response = await signingIn.pending;
    const cookie = cookieOf(response);
    expect(cookie ? (await t.api("/api/me", { cookie })).status : response.status).toBe(401);
  });

  test("sharing with a new address still open when the reset lands invites no one", async () => {
    const { id } = await published(t, ownerToken, { slug: "shared-late", visibility: "org" });
    const victim = await member("admin");
    const held = [
      await heldRequest(t, queries, `/api/artifacts/${id}/access`, {
        method: "POST",
        cookie: victim.cookie,
        json: { email: "artifact-late@example.com", permission: "comment" },
      }),
      await heldRequest(t, queries, "/api/projects/camerabuddy/access", {
        method: "POST",
        cookie: victim.cookie,
        json: { email: "space-late@example.com", permission: "view" },
      }),
    ];
    await reset(victim.id, "the password after the reset");
    for (const request of held) expect((await request.finish()).status).toBe(401);
    const sent = await t.server.db.select({ email: invites.email }).from(invites);
    expect(sent.map((row) => row.email)).not.toContain("artifact-late@example.com");
    expect(sent.map((row) => row.email)).not.toContain("space-late@example.com");
  });

  test("a CLI sign-in collected as the reset lands gets no working token", async () => {
    const victim = await member();
    const started = await json<{ deviceCode: string; userCode: string }>(
      await t.api("/api/device/start", { method: "POST", json: { clientName: "laptop" } }),
    );
    const approve = await t.api(`/api/device/${started.userCode}/approve`, {
      method: "POST",
      cookie: victim.cookie,
    });
    expect(approve.status).toBe(200);
    const polling = await t.server.db.transaction(async (tx) => {
      await tx.execute(sql`select id from people where id = ${victim.id} for no key update`);
      await tx.execute(sql`lock table tokens in share mode`);
      const pending = t.api("/api/device/poll", { method: "POST", json: { deviceCode: started.deviceCode } });
      await rowLockWaiters(tx);
      await endSignIns(tx, victim.id, t.clock.now());
      return { pending };
    });
    const result = await json<{ token?: string }>(await polling.pending);
    expect(result.token ? (await t.api("/api/me", { bearer: result.token })).status : 401).toBe(401);
  });

  test("a CLI sign-in approved as the reset lands is not approved", async () => {
    const victim = await member();
    const started = await json<{ deviceCode: string; userCode: string }>(
      await t.api("/api/device/start", { method: "POST", json: { clientName: "laptop" } }),
    );
    const approving = await t.server.db.transaction(async (tx) => {
      await tx.execute(sql`select id from people where id = ${victim.id} for no key update`);
      await tx.execute(sql`lock table device_codes in share mode`);
      const pending = t.api(`/api/device/${started.userCode}/approve`, {
        method: "POST",
        cookie: victim.cookie,
      });
      await rowLockWaiters(tx);
      await endSignIns(tx, victim.id, t.clock.now());
      return { pending };
    });
    expect((await approving.pending).status).toBe(401);
    const [row] = await t.server.db
      .select({ status: deviceCodes.status })
      .from(deviceCodes)
      .where(eq(deviceCodes.deviceCodeHash, sha256(started.deviceCode)));
    expect(row?.status).toBe("pending");
  });
});
