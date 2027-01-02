import {
  DEFAULT_ORG_SETTINGS,
  normalizeTrustedOrigins,
  OrgSettings,
  TRUSTED_ORIGINS_MAX,
  type TrustedOriginAdded,
  type TrustedOriginRemoved,
} from "@artifacts/schema";
import { eq } from "drizzle-orm";
import { org } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { ApiError } from "../http/errors.ts";

/** Atomically adds an already-normalized HTTPS origin to `org.settings.trustedOrigins`. */
export async function addTrustedOrigin(
  deps: Pick<Deps, "db">,
  orgId: string,
  origin: string,
): Promise<TrustedOriginAdded> {
  return deps.db.transaction(async (tx) => {
    const [row] = await tx.select().from(org).where(eq(org.id, orgId)).for("update").limit(1);
    if (!row) throw new ApiError("not_found", "Not found.");
    const current = { ...DEFAULT_ORG_SETTINGS, ...row.settings };
    const existing = normalizeTrustedOrigins(
      Array.isArray(current.trustedOrigins) ? current.trustedOrigins : [],
    );
    if (existing.includes(origin)) return { origin, added: false, trustedOrigins: existing };
    if (existing.length >= TRUSTED_ORIGINS_MAX) {
      throw new ApiError("invalid", `You can trust at most ${TRUSTED_ORIGINS_MAX} origins.`);
    }
    const trustedOrigins = [...existing, origin];
    const settings = OrgSettings.parse({ ...current, trustedOrigins });
    await tx.update(org).set({ settings }).where(eq(org.id, orgId));
    return { origin, added: true, trustedOrigins };
  });
}

/** Atomically removes an already-normalized HTTPS origin from `org.settings.trustedOrigins`. */
export async function removeTrustedOrigin(
  deps: Pick<Deps, "db">,
  orgId: string,
  origin: string,
): Promise<TrustedOriginRemoved> {
  return deps.db.transaction(async (tx) => {
    const [row] = await tx.select().from(org).where(eq(org.id, orgId)).for("update").limit(1);
    if (!row) throw new ApiError("not_found", "Not found.");
    const current = { ...DEFAULT_ORG_SETTINGS, ...row.settings };
    const existing = normalizeTrustedOrigins(
      Array.isArray(current.trustedOrigins) ? current.trustedOrigins : [],
    );
    const trustedOrigins = existing.filter((entry) => entry !== origin);
    const removed = trustedOrigins.length !== existing.length;
    if (removed) {
      const settings = OrgSettings.parse({ ...current, trustedOrigins });
      await tx.update(org).set({ settings }).where(eq(org.id, orgId));
    }
    return { origin, removed, trustedOrigins };
  });
}
