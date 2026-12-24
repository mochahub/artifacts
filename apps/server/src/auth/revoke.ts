import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db, Tx } from "../db/index.ts";
import { deviceCodes, invites, oauthGrants, resetLinks, sessions, tokens } from "../db/schema.ts";

/** One connector, and every token issued from it. Replaying a used code or refresh token does this too. */
export async function revokeGrant(db: Pick<Db | Tx, "update">, grantId: string, now: Date) {
  await db.update(oauthGrants).set({ revokedAt: now }).where(eq(oauthGrants.id, grantId));
  await db
    .update(tokens)
    .set({ revokedAt: now })
    .where(and(eq(tokens.grantId, grantId), isNull(tokens.revokedAt)));
}

/** Every connector a person signed in. Their refresh tokens end with the grant (see the token route). */
export async function revokeGrants(tx: Tx, personId: string, now: Date) {
  await tx
    .update(oauthGrants)
    .set({ revokedAt: now })
    .where(and(eq(oauthGrants.personId, personId), isNull(oauthGrants.revokedAt)));
  await tx
    .update(tokens)
    .set({ revokedAt: now })
    .where(and(eq(tokens.personId, personId), eq(tokens.kind, "oauth"), isNull(tokens.revokedAt)));
}

/**
 * Everything a person is signed in with: sessions, CLI and connector tokens, connectors, and a CLI sign-in
 * they approved that hasn't collected its token. A reset and a removal both end these (04); organization
 * tokens aren't anyone's, so they stay.
 */
export async function endSignIns(tx: Tx, personId: string, now: Date) {
  await tx.delete(sessions).where(eq(sessions.personId, personId));
  await tx
    .update(tokens)
    .set({ revokedAt: now })
    .where(
      and(eq(tokens.personId, personId), inArray(tokens.kind, ["cli", "oauth"]), isNull(tokens.revokedAt)),
    );
  await revokeGrants(tx, personId, now);
  await tx
    .update(deviceCodes)
    .set({ status: "denied" })
    .where(and(eq(deviceCodes.personId, personId), eq(deviceCodes.status, "approved")));
}

/** The invites and reset links they issued: one to a throwaway address would bring them straight back. */
export async function revokeIssued(tx: Tx, personId: string, now: Date) {
  await tx
    .update(invites)
    .set({ revokedAt: now })
    .where(and(eq(invites.createdBy, personId), isNull(invites.acceptedAt), isNull(invites.revokedAt)));
  await tx
    .update(resetLinks)
    .set({ usedAt: now })
    .where(and(eq(resetLinks.createdBy, personId), isNull(resetLinks.usedAt)));
}

/** The organization tokens they made, which keep acting as the organization until someone revokes them. */
export async function revokeOrgTokens(tx: Tx, personId: string, now: Date) {
  await tx
    .update(tokens)
    .set({ revokedAt: now })
    .where(and(eq(tokens.kind, "org"), eq(tokens.createdBy, personId), isNull(tokens.revokedAt)));
}
