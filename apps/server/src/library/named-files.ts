import { and, eq, isNull, sql } from "drizzle-orm";
import { boardVersions, frames, pages, versions } from "../db/schema.ts";
import type { Deps } from "../deps.ts";

/** Hashes kept in memory, about 100 bytes each. */
const MAX_HASHES = 50_000;

/**
 * Which stored files an artifact's live versions name, for `/r/:hash`. A page asks for its pictures one
 * request each, so what the latest version names is read once and kept: a version's files, frames and
 * board never change, and the latest can't be removed. What can change is asked every time: a cover, a
 * board's thumbnail, and anything only an older version names.
 */
export class NamedFiles {
  private readonly kept = new Map<string, Set<string>>();
  private readonly loading = new Map<string, Promise<Set<string>>>();
  private count = 0;

  constructor(
    private readonly db: Deps["db"],
    private readonly limit = MAX_HASHES,
  ) {}

  async has(artifact: { id: string; latestVersion: number }, hash: string): Promise<boolean> {
    return (await this.latest(artifact)).has(hash) || (await this.named(artifact.id, hash));
  }

  private async latest({ id, latestVersion }: { id: string; latestVersion: number }) {
    const key = `${id}/${latestVersion}`;
    const kept = this.kept.get(key);
    if (kept) {
      // Used last, so dropped last.
      this.kept.delete(key);
      this.kept.set(key, kept);
      return kept;
    }
    // A page's pictures all ask at once: the first one's answer does for the rest.
    const loading = this.loading.get(key);
    if (loading) return loading;
    const load = this.read(id, latestVersion).finally(() => this.loading.delete(key));
    this.loading.set(key, load);
    const hashes = await load;
    this.keep(key, hashes);
    return hashes;
  }

  private keep(key: string, hashes: Set<string>) {
    this.kept.set(key, hashes);
    this.count += hashes.size;
    for (const [oldest, { size }] of this.kept) {
      if (this.count <= this.limit || oldest === key) break;
      this.kept.delete(oldest);
      this.count -= size;
    }
  }

  private async read(artifactId: string, n: number): Promise<Set<string>> {
    const rows = await this.db.execute<{ hash: string }>(sql`
      with v as (
        select id, files from versions where artifact_id = ${artifactId} and n = ${n} and deleted_at is null
      )
      select jsonb_path_query(files, '$.*.hash') #>> '{}' as hash from v
      union select jsonb_path_query(f.renders, '$.*') #>> '{}' from frames f join v on v.id = f.version_id
      union select jsonb_path_query(
          b.snapshot, '$.objects[*] ? (@.kind == "rendered_frame").data.renders.*'
        ) #>> '{}' from board_versions b join v on v.id = b.version_id
    `);
    return new Set(rows.map((row) => row.hash));
  }

  /** Whether any live version names it, anywhere. */
  private async named(artifactId: string, hash: string): Promise<boolean> {
    const hashJson = JSON.stringify({ h: hash });
    const [found] = await this.db
      .select({ n: versions.n })
      .from(versions)
      .where(
        and(
          eq(versions.artifactId, artifactId),
          isNull(versions.deletedAt),
          sql`(
            jsonb_path_exists(${versions.files}, '$.*.hash ? (@ == $h)', ${hashJson}::jsonb)
            or exists (
              select 1 from ${pages}
              where ${pages.versionId} = ${versions.id}
                and ${pages.meta}->'cover'->>'hash' = ${hash}
            )
            or exists (
              select 1 from ${frames}
              where ${frames.versionId} = ${versions.id}
                and jsonb_path_exists(${frames.renders}, '$.* ? (@ == $h)', ${hashJson}::jsonb)
            )
            or exists (
              select 1 from ${boardVersions}
              where ${boardVersions.versionId} = ${versions.id}
                and (
                  ${boardVersions.renders}->'thumbnail'->>'hash' = ${hash}
                  or jsonb_path_exists(${boardVersions.snapshot}, '$.objects[*] ? (@.kind == "rendered_frame").data.renders.* ? (@ == $h)', ${hashJson}::jsonb)
                )
            )
          )`,
        ),
      )
      .limit(1);
    return found !== undefined;
  }
}
