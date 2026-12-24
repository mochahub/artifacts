import { and, eq, gt, isNull } from "drizzle-orm";
import type { Tx } from "../db/index.ts";
import { people, sessions, tokens } from "../db/schema.ts";
import { ApiError } from "../http/errors.ts";
import type { Caller } from "./caller.ts";

/**
 * Holds a person's row until the transaction ends. A reset, a removal and a role change hold it too, so a
 * write made under it and the revocation that would end it always happen one after the other (04).
 * Lock order: this row first, then anything else.
 */
export const lockPerson = async (tx: Tx, personId: string) => {
  const [row] = await tx.select().from(people).where(eq(people.id, personId)).for("no key update");
  return row;
};

/**
 * The last check before a write that rests on who the caller is. The guard read the caller before the
 * body arrived; this reads them again under the person's lock, in the write's own transaction.
 */
export async function lockLiveCaller(
  tx: Tx,
  caller: Extract<Caller, { kind: "person" | "cliToken" }>,
  now: Date,
) {
  const person = await lockPerson(tx, caller.person.id);
  if (!person || person.removedAt) throw new ApiError("unauthenticated", "Sign in first.");
  // Read after the lock, so a sign-in ended while this waited is seen.
  const [live] =
    caller.kind === "person"
      ? await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(and(eq(sessions.id, caller.sessionId), gt(sessions.expiresAt, now)))
      : await tx
          .select({ id: tokens.id })
          .from(tokens)
          .where(and(eq(tokens.id, caller.tokenId), isNull(tokens.revokedAt)));
  if (!live) throw new ApiError("unauthenticated", "Sign in first.");
  if (person.role !== caller.person.role) {
    throw new ApiError("forbidden", "Your role changed. Reload and try again.");
  }
  return person;
}
