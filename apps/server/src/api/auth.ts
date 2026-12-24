import type { Me, PersonResponse, ResetPreview, SessionList } from "@artifacts/schema";
import { ChangePassword, PASSWORD_MAX, PasswordSignIn, Reauth, ResetPassword } from "@artifacts/schema";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { mayTouchRole, runsTheOrg } from "../auth/can.ts";
import { lockLiveCaller, lockPerson } from "../auth/live.ts";
import type { Passkeys } from "../auth/passkeys.ts";
import { endSignIns, revokeGrant, revokeIssued } from "../auth/revoke.ts";
import { sha256 } from "../auth/secrets.ts";
import { clearCookie, markReauthed, personView, SESSION_COOKIE, startSession } from "../auth/sessions.ts";
import type { Tx } from "../db/index.ts";
import { lockOwners } from "../db/locks.ts";
import {
  identities,
  oauthGrants,
  passkeys as passkeyRows,
  passwords,
  people,
  resetLinks,
  sessions,
  tokens,
} from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import type { ApiContext, Routes } from "../http/routes.ts";

/** Verifying against this when the email is unknown keeps both answers the same speed. */
const dummyHash = Bun.password.hash("not a real password", { algorithm: "argon2id" });

export function authRoutes(routes: Routes, deps: Deps, passkeys: Passkeys) {
  const { db, clock, limits } = deps;

  async function checkPassword(orgId: string, email: string, password: string) {
    const [row] = await db
      .select({ person: people, hash: passwords.hash })
      .from(people)
      .leftJoin(passwords, eq(passwords.personId, people.id))
      .where(
        and(eq(people.orgId, orgId), sql`lower(${people.email}) = lower(${email})`, isNull(people.removedAt)),
      )
      .limit(1);
    const ok = await Bun.password.verify(password, row?.hash ?? (await dummyHash));
    // No password row means no password can be right, whatever the dummy hash says.
    return ok && row?.hash ? { ...row.person, hash: row.hash } : null;
  }

  routes.post("/api/auth/password", { public: true }, async (c) => {
    const body = await parseBody(c, PasswordSignIn);
    const account = body.email.toLowerCase();
    limits.checkPassword(account, deps.clientIp(c));
    // No password this long exists (04), so don't hash it, and don't count it against the account.
    if (body.password.length > PASSWORD_MAX) {
      throw new ApiError("unauthenticated", "That email or password isn't right.");
    }
    const person = await checkPassword(c.get("org").id, body.email, body.password);
    if (!person) {
      limits.passwordFailed(account);
      throw new ApiError("unauthenticated", "That email or password isn't right.");
    }
    limits.passwordOk(account);
    // A reset while the hash was checked replaces the password this proved.
    await startSession(c, deps, person.orgId, person.id, async (tx) => {
      const [current] = await tx
        .select({ hash: passwords.hash })
        .from(passwords)
        .where(eq(passwords.personId, person.id));
      return current?.hash === person.hash;
    });
    return c.json({ person: personView(person) } satisfies PersonResponse);
  });

  // A CLI token can end itself, so `artifacts logout` leaves nothing valid behind.
  routes.post("/api/auth/logout", { action: "account.read" }, async (c) => {
    const caller = c.var.caller;
    if (caller.kind === "person") {
      await db.delete(sessions).where(eq(sessions.id, caller.sessionId));
      clearCookie(c, SESSION_COOKIE);
    } else if (caller.kind === "cliToken") {
      await db.update(tokens).set({ revokedAt: clock.now() }).where(eq(tokens.id, caller.tokenId));
    }
    return c.json({ ok: true });
  });

  routes.post("/api/auth/reauth", { action: "account.manage" }, async (c) => {
    const caller = c.var.caller;
    const body = await parseBody(c, Reauth);
    if (!("password" in body)) {
      await passkeys.reauth(c.var.org, caller, body.challengeId, body.response);
      return c.json({ ok: true });
    }
    const account = caller.person.email.toLowerCase();
    limits.checkPassword(account, deps.clientIp(c));
    if (body.password.length > PASSWORD_MAX)
      throw new ApiError("unauthenticated", "That password isn't right.");
    const person = await checkPassword(c.var.org.id, caller.person.email, body.password);
    if (!person) {
      limits.passwordFailed(account);
      throw new ApiError("unauthenticated", "That password isn't right.");
    }
    limits.passwordOk(account);
    await markReauthed(deps, caller.sessionId);
    return c.json({ ok: true });
  });

  // Answers recent_auth_required, so the viewer can confirm someone before a redirect it can't retry.
  routes.post("/api/auth/reauth/check", { action: "account.manage", recentAuth: true }, (c) =>
    c.json({ ok: true }),
  );

  routes.get("/api/me", { action: "account.read" }, (c) => {
    const caller = c.var.caller;
    return c.json({
      person: caller.person,
      org: { name: c.var.org.name },
      recentAuth: caller.kind === "person" && caller.recentAuth,
      ...(caller.kind === "cliToken" ? { scopes: caller.scopes } : {}),
    } satisfies Me);
  });

  routes.get("/api/me/sessions", { action: "account.manage" }, async (c) => {
    const caller = c.var.caller;
    const now = clock.now();
    const [open, cli, connectors] = await Promise.all([
      db
        .select()
        .from(sessions)
        .where(and(eq(sessions.personId, caller.person.id), gt(sessions.expiresAt, now)))
        .orderBy(desc(sessions.lastSeenAt)),
      db
        .select()
        .from(tokens)
        .where(and(eq(tokens.personId, caller.person.id), eq(tokens.kind, "cli"), isNull(tokens.revokedAt)))
        .orderBy(desc(tokens.createdAt)),
      db
        .select()
        .from(oauthGrants)
        .where(and(eq(oauthGrants.personId, caller.person.id), isNull(oauthGrants.revokedAt)))
        .orderBy(desc(oauthGrants.createdAt)),
    ]);
    return c.json([
      ...open.map((row) => ({
        id: row.id,
        kind: "session" as const,
        name: row.domain,
        userAgent: row.userAgent,
        lastSeenAt: row.lastSeenAt.toISOString(),
        current: row.id === caller.sessionId,
      })),
      ...cli.map((row) => ({
        id: row.id,
        kind: "cli" as const,
        name: row.name,
        userAgent: null,
        lastSeenAt: row.lastUsedAt?.toISOString() ?? null,
        current: false,
      })),
      ...connectors.map((row) => ({
        id: row.id,
        kind: "connector" as const,
        name: row.clientName,
        userAgent: null,
        lastSeenAt: row.lastUsedAt?.toISOString() ?? null,
        current: false,
      })),
    ] satisfies SessionList);
  });

  routes.delete("/api/me/sessions/:id", { action: "account.manage" }, async (c) => {
    const caller = c.var.caller;
    const id = c.req.param("id") as string;
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new ApiError("not_found", "Not found.");
    const ended = await db
      .delete(sessions)
      .where(and(eq(sessions.id, id), eq(sessions.personId, caller.person.id)))
      .returning({ id: sessions.id });
    if (ended.length > 0) return c.json({ ok: true });
    const [grant] = await db
      .select({ id: oauthGrants.id })
      .from(oauthGrants)
      .where(
        and(
          eq(oauthGrants.id, id),
          eq(oauthGrants.personId, caller.person.id),
          isNull(oauthGrants.revokedAt),
        ),
      )
      .limit(1);
    if (grant) {
      await revokeGrant(db, grant.id, clock.now());
      return c.json({ ok: true });
    }
    const revoked = await db
      .update(tokens)
      .set({ revokedAt: clock.now() })
      .where(and(eq(tokens.id, id), eq(tokens.personId, caller.person.id), isNull(tokens.revokedAt)))
      .returning({ id: tokens.id });
    if (revoked.length === 0) throw new ApiError("not_found", "Not found.");
    return c.json({ ok: true });
  });

  routes.post("/api/me/password", { action: "account.manage", recentAuth: true }, async (c) => {
    const caller = c.var.caller;
    const { password } = await parseBody(c, ChangePassword);
    const hash = await hashPassword(password);
    await db.transaction(async (tx) => {
      await lockLiveCaller(tx, caller, clock.now());
      await setPassword(tx, c.var.org.id, caller.person.id, hash);
      await tx
        .delete(sessions)
        .where(and(eq(sessions.personId, caller.person.id), ne(sessions.id, caller.sessionId)));
    });
    return c.json({ ok: true });
  });

  const hashPassword = (password: string) => Bun.password.hash(password, { algorithm: "argon2id" });

  /** Under the person's lock, so the write and whatever a reset ends are never interleaved. */
  async function setPassword(tx: Tx, orgId: string, personId: string, hash: string) {
    const updatedAt = clock.now();
    await tx
      .insert(passwords)
      .values({ personId, orgId, hash, updatedAt })
      .onConflictDoUpdate({ target: passwords.personId, set: { hash, updatedAt } });
    // A new password ends the reset links still out there, or a leaked one would undo it.
    await tx
      .update(resetLinks)
      .set({ usedAt: updatedAt })
      .where(and(eq(resetLinks.personId, personId), isNull(resetLinks.usedAt)));
  }

  async function liveReset(c: ApiContext) {
    const [link] = await db
      .select()
      .from(resetLinks)
      .where(
        and(
          eq(resetLinks.orgId, c.get("org").id),
          eq(resetLinks.tokenHash, sha256(c.req.param("token") as string)),
        ),
      )
      .limit(1);
    if (!link || link.usedAt || link.expiresAt <= clock.now()) {
      throw new ApiError(
        "gone",
        "This reset link has expired or was already used. Ask an admin for a new one.",
      );
    }
    return link;
  }

  routes.get("/api/reset/:token", { public: true }, async (c) => {
    const link = await liveReset(c);
    const [person] = await db.select().from(people).where(eq(people.id, link.personId)).limit(1);
    if (!person || person.removedAt) throw new ApiError("gone", "This reset link no longer works.");
    return c.json({ email: person.email } satisfies ResetPreview);
  });

  routes.post("/api/reset/:token", { public: true }, async (c) => {
    const link = await liveReset(c);
    const { password } = await parseBody(c, ResetPassword);
    const hash = await hashPassword(password);
    // A reset is the way back from a suspected takeover, so nothing the attacker holds may outlive it:
    // sessions, CLI tokens, passkeys and linked Google accounts all end, and so do the invites and reset
    // links issued as this person. (A routine password change leaves all but the sessions alone.)
    // Org tokens aren't personal, so they stay. It all happens under the person's lock, so a request
    // they had open either finishes first, and is ended here, or sees the reset and stops.
    const now = clock.now();
    const person = await db.transaction(async (tx) => {
      // Before the person: resets of two people who issued each other's links take them in one order.
      await lockOwners(tx);
      const person = await lockPerson(tx, link.personId);
      if (!person || person.removedAt) throw new ApiError("gone", "This reset link no longer works.");
      // The link speaks for whoever issued it, so it works only while they could still issue it for this
      // person's role now (03, "People"). The setup token's recovery links have no issuer.
      if (link.createdBy) {
        const [issuer] = await tx.select().from(people).where(eq(people.id, link.createdBy));
        if (!issuer || issuer.removedAt || !runsTheOrg(issuer) || !mayTouchRole(issuer, person.role)) {
          throw new ApiError("gone", "This reset link no longer works. Ask an admin for a new one.");
        }
      }
      const used = await tx
        .update(resetLinks)
        .set({ usedAt: now })
        .where(and(eq(resetLinks.id, link.id), isNull(resetLinks.usedAt)))
        .returning({ id: resetLinks.id });
      if (used.length === 0) throw new ApiError("gone", "This reset link was already used.");
      await setPassword(tx, link.orgId, person.id, hash);
      await endSignIns(tx, person.id, now);
      await revokeIssued(tx, person.id, now);
      await tx.delete(passkeyRows).where(eq(passkeyRows.personId, person.id));
      await tx.delete(identities).where(eq(identities.personId, person.id));
      return person;
    });
    await startSession(c, deps, link.orgId, person.id);
    return c.json({ person: personView(person) } satisfies PersonResponse);
  });
}
