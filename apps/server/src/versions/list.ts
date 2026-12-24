import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Db } from "../db/index.ts";
import { blocks, frames, people, versions } from "../db/schema.ts";
import type { Deps } from "../deps.ts";

/** What a list of versions shows. Never `files`, which can name thousands. */
const LISTED = {
  id: versions.id,
  n: versions.n,
  name: versions.name,
  message: versions.message,
  agent: versions.agent,
  publishedAt: versions.publishedAt,
  restoredFrom: versions.restoredFrom,
  summary: versions.summary,
  tags: versions.tags,
};

export const listVersions = (deps: Pick<Deps, "db">, artifactId: string, limit?: number) => {
  const query = deps.db
    .select({ version: LISTED, by: people.name })
    .from(versions)
    .innerJoin(people, eq(people.id, versions.publishedBy))
    .where(and(eq(versions.artifactId, artifactId), isNull(versions.deletedAt)))
    .orderBy(desc(versions.n));
  return limit === undefined ? query : query.limit(limit);
};

/**
 * How many frames or blocks each live version added, removed or changed since the live one before it: what
 * `changes` in diff.ts would find, counted where the hashes are, so a long history isn't loaded to show
 * two numbers a row. The first version has none.
 */
async function changeCounts(
  db: Pick<Db, "execute">,
  artifactId: string,
  table: typeof frames | typeof blocks,
  key: PgColumn,
): Promise<Map<string, number>> {
  const name = sql.identifier(key.name);
  const rows = await db.execute<{ id: string; n: number }>(sql`
    with live as (
      select id, lag(id) over (order by n) as before from versions
      where artifact_id = ${artifactId} and deleted_at is null
    ), pairs as (
      select live.id, item.page_key, item.${name} as key, item.content_hash as after_hash, null as before_hash
      from live join ${table} item on item.version_id = live.id where live.before is not null
      union all
      select live.id, item.page_key, item.${name}, null, item.content_hash
      from live join ${table} item on item.version_id = live.before
    ), compared as (
      select id, max(after_hash) as after_hash, max(before_hash) as before_hash
      from pairs group by id, page_key, key
    )
    select id, count(*)::int as n from compared where after_hash is distinct from before_hash
    group by id
  `);
  return new Map(rows.map((row) => [row.id, row.n]));
}

export async function versionChanges(db: Pick<Db, "execute">, artifactId: string) {
  const [frameCounts, blockCounts] = await Promise.all([
    changeCounts(db, artifactId, frames, frames.frameKey),
    changeCounts(db, artifactId, blocks, blocks.blockKey),
  ]);
  return (id: string) => ({ frames: frameCounts.get(id) ?? 0, blocks: blockCounts.get(id) ?? 0 });
}
