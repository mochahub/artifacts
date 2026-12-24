import type { DeviceDetails, DeviceStarted } from "@artifacts/schema";
import { DevicePoll, DeviceStart, HOUR_MS, MINUTE_MS } from "@artifacts/schema";
import { and, eq, gt } from "drizzle-orm";
import type { CallerFor } from "../auth/can.ts";
import { lockLiveCaller, lockPerson } from "../auth/live.ts";
import { newUserCode, randomSecret, sha256 } from "../auth/secrets.ts";
import { createCliToken, personView } from "../auth/sessions.ts";
import { deviceCodes } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import type { RouteRequest, Routes } from "../http/routes.ts";

const EXPIRES_IN = 600;
export const POLL_INTERVAL_S = 5;

const normalize = (code: string) => {
  const letters = code.toUpperCase().replace(/[^A-Z]/g, "");
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
};

export function deviceRoutes(routes: Routes, deps: Deps) {
  const { db, env, clock, limits } = deps;

  routes.post("/api/device/start", { public: true }, async (c) => {
    limits.hit(`device-start:${deps.clientIp(c)}`, 10, HOUR_MS);
    const body = await parseBody(c, DeviceStart);
    const deviceCode = randomSecret();
    const userCode = newUserCode();
    const now = clock.now();
    await db.insert(deviceCodes).values({
      id: Bun.randomUUIDv7(),
      orgId: c.get("org").id,
      deviceCodeHash: sha256(deviceCode),
      userCode,
      clientName: body.clientName,
      agent: body.agent ?? null,
      ip: deps.clientIp(c),
      userAgent: c.req.header("user-agent") ?? null,
      createdAt: now,
      expiresAt: new Date(now.getTime() + EXPIRES_IN * 1000),
    });
    return c.json({
      deviceCode,
      userCode,
      verificationUrl: `${env.publicUrl}/device`,
      interval: POLL_INTERVAL_S,
      expiresIn: EXPIRES_IN,
    } satisfies DeviceStarted);
  });

  routes.post("/api/device/poll", { public: true }, async (c) => {
    const { deviceCode } = await parseBody(c, DevicePoll);
    const hash = sha256(deviceCode);
    const [row] = await db
      .select()
      .from(deviceCodes)
      .where(and(eq(deviceCodes.orgId, c.get("org").id), eq(deviceCodes.deviceCodeHash, hash)))
      .limit(1);
    if (!row) throw new ApiError("not_found", "Not found.");
    limits.hit(`device-poll:${hash}`, 1, POLL_INTERVAL_S * 1000);
    if (row.status === "denied") return c.json({ status: "denied" });
    if (row.status === "used" || row.expiresAt <= clock.now()) {
      throw new ApiError("gone", "This sign-in expired. Run artifacts login again.");
    }
    if (row.status === "pending") return c.json({ status: "pending" });

    // Under the person's lock, so a reset either sees the token made here or stops this poll.
    const { person, token } = await db.transaction(async (tx) => {
      const person = await lockPerson(tx, row.personId as string);
      if (!person || person.removedAt) throw new ApiError("gone", "This sign-in no longer works.");
      // Only one poll can move it from approved to used, so the token is handed out once.
      const claimed = await tx
        .update(deviceCodes)
        .set({ status: "used" })
        .where(and(eq(deviceCodes.id, row.id), eq(deviceCodes.status, "approved")))
        .returning({ id: deviceCodes.id });
      if (claimed.length === 0) throw new ApiError("gone", "This sign-in was already used or ended.");
      const token = await createCliToken(tx, {
        orgId: row.orgId,
        personId: person.id,
        name: `artifacts CLI on ${row.clientName}`,
        now: clock.now(),
      });
      return { person, token };
    });
    return c.json({ status: "approved", token, person: personView(person) });
  });

  async function pending(c: RouteRequest<CallerFor<"account.manage">>) {
    // Codes are short enough to type, so a signed-in person can't be left to try them all.
    limits.hit(`device-code:${c.var.caller.person.id}`, 30, 15 * MINUTE_MS);
    const [row] = await db
      .select()
      .from(deviceCodes)
      .where(
        and(
          eq(deviceCodes.orgId, c.var.org.id),
          eq(deviceCodes.userCode, normalize(c.req.param("userCode") as string)),
          eq(deviceCodes.status, "pending"),
          gt(deviceCodes.expiresAt, clock.now()),
        ),
      )
      .limit(1);
    if (!row)
      throw new ApiError(
        "not_found",
        "That code isn't waiting for approval. Check the code in your terminal.",
      );
    return row;
  }

  routes.get("/api/device/:userCode", { action: "account.manage" }, async (c) => {
    const row = await pending(c);
    return c.json({
      clientName: row.clientName,
      agent: row.agent,
      createdAt: row.createdAt.toISOString(),
      ip: row.ip,
      userAgent: row.userAgent,
    } satisfies DeviceDetails);
  });

  routes.post("/api/device/:userCode/approve", { action: "account.manage", recentAuth: true }, async (c) => {
    const row = await pending(c);
    await db.transaction(async (tx) => {
      await lockLiveCaller(tx, c.var.caller, clock.now());
      const approved = await tx
        .update(deviceCodes)
        .set({ status: "approved", personId: c.var.caller.person.id })
        .where(and(eq(deviceCodes.id, row.id), eq(deviceCodes.status, "pending")))
        .returning({ id: deviceCodes.id });
      if (approved.length === 0) throw new ApiError("not_found", "That code isn't waiting for approval.");
    });
    return c.json({ ok: true });
  });

  routes.post("/api/device/:userCode/deny", { action: "account.manage" }, async (c) => {
    const row = await pending(c);
    await db.update(deviceCodes).set({ status: "denied" }).where(eq(deviceCodes.id, row.id));
    return c.json({ ok: true });
  });
}
