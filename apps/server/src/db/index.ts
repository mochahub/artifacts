import { AsyncLocalStorage } from "node:async_hooks";
import { Brand, DEFAULT_ORG_SETTINGS, normalizeTrustedOrigins, type OrgSettings } from "@artifacts/schema";
import { asc } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.ts";

export type Db = ReturnType<typeof connect>["db"];
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The transaction whose callback this code runs in, for a strict pool. */
const holding = new AsyncLocalStorage<{ open: boolean }>();

/**
 * Refuses a pool query made while a transaction's callback runs. Ten transactions that each wait for an
 * eleventh connection never finish, so everything inside one goes through it: `inTx(deps, tx)`.
 */
function strictly(client: postgres.Sql): postgres.Sql {
  const refuse = (query: string) => {
    if (holding.getStore()?.open)
      throw new Error(`A pool query inside a transaction: use inTx(deps, tx). ${query.slice(0, 120)}`);
  };
  return new Proxy(client, {
    get(target, key) {
      if (key === "unsafe")
        return (...args: Parameters<typeof target.unsafe>) => {
          refuse(args[0]);
          return target.unsafe(...args);
        };
      if (key === "begin")
        return (...args: unknown[]) => {
          refuse("begin");
          const work = args.pop() as (tx: unknown) => unknown;
          const state = { open: true };
          const begin = target.begin as (...args: unknown[]) => Promise<unknown>;
          return begin(...args, (tx: unknown) => holding.run(state, () => work(tx))).finally(() => {
            state.open = false;
          });
        };
      return Reflect.get(target, key);
    },
  });
}

/** `strict` is for tests. In production a query that slips through is slow, not refused. */
export type PoolOptions = { max?: number; strict?: boolean; onQuery?(query: string): void };

export function connect(url: string, { max = 10, strict = false, onQuery }: PoolOptions = {}) {
  const client = postgres(url, {
    max,
    onnotice: () => {},
    ...(onQuery ? { debug: (_connection: number, query: string) => onQuery(query) } : {}),
  });
  return {
    db: drizzle({ client: strict ? strictly(client) : client, schema }),
    close: () => client.end({ timeout: 5 }),
  };
}

/** The same deps on a transaction's own connection, for helpers that read through `deps.db`. */
export const inTx = <D extends { db: Db }>(deps: D, tx: Tx): D => ({ ...deps, db: tx as unknown as Db });

export type OrgRow = Omit<typeof schema.org.$inferSelect, "settings" | "brand"> & {
  settings: OrgSettings;
  brand: Brand | null;
};

/** The deployment's one organization; null means setup mode (04). */
export async function findOrg(db: Db): Promise<OrgRow | null> {
  const [row] = await db.select().from(schema.org).orderBy(asc(schema.org.id)).limit(1);
  if (!row) return null;
  // Stored before a setting existed, it takes the default, and nothing needs rewriting.
  const brand = Brand.safeParse(row.brand);
  const merged = { ...DEFAULT_ORG_SETTINGS, ...row.settings };
  return {
    ...row,
    settings: {
      ...merged,
      trustedOrigins: normalizeTrustedOrigins(
        Array.isArray(merged.trustedOrigins) ? merged.trustedOrigins : [],
      ),
    },
    brand: brand.success ? brand.data : null,
  };
}

/** Postgres refused a duplicate: two requests raced for one unique value, and the index settled it. */
export const isUniqueViolation = (error: unknown) => {
  const { code, cause } = error as { code?: string; cause?: { code?: string } };
  return (cause?.code ?? code) === "23505";
};

export const containing = (text: string) => `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
