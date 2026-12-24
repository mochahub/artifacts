import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { runMigrations } from "../src/db/migrate.ts";
import { createDatabase } from "./helpers.ts";

/**
 * Threads moved before every removed version was recorded: the migration lists the two it can be sure of,
 * and scrubs a thread whose quote or crop came from one that is already purged.
 */
test("thread origins migration lists the versions it is sure of and scrubs purged ones", async () => {
  const database = await createDatabase({ empty: true });
  const sql = postgres(database.url, { max: 1, onnotice: () => {} });
  const scratchRoot = join(import.meta.dir, "../../../.artifacts");
  mkdirSync(scratchRoot, { recursive: true });
  const previous = mkdtempSync(join(scratchRoot, "origins-migration-"));
  try {
    const source = join(import.meta.dir, "../drizzle");
    const journal = JSON.parse(readFileSync(join(source, "meta/_journal.json"), "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    const entries = journal.entries.filter((entry) => entry.idx <= 32);
    mkdirSync(join(previous, "meta"));
    writeFileSync(join(previous, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
    for (const entry of entries) cpSync(join(source, `${entry.tag}.sql`), join(previous, `${entry.tag}.sql`));
    await migrate(drizzle({ client: sql }), { migrationsFolder: previous });

    const org = crypto.randomUUID();
    const person = crypto.randomUUID();
    const project = crypto.randomUUID();
    await sql`insert into org (id,name,home_domain,settings,pseudonym_key) values
      (${org},'Migration fixture','viewer.test','{}',${Buffer.alloc(32)})`;
    await sql`insert into people (id,org_id,email,name,role) values
      (${person},${org},'author@example.test','Author','member')`;
    await sql`insert into projects (id,org_id,slug,name) values (${project},${org},'p','P')`;
    const artifact = async (slug: string, live: number[], removed: number[]) => {
      const id = crypto.randomUUID();
      await sql`insert into artifacts (id,org_id,project_id,slug,title,visibility,publisher_id) values
        (${id},${org},${project},${slug},${slug},'org',${person})`;
      for (const n of [...live, ...removed])
        await sql`insert into versions (id,org_id,artifact_id,n,files,published_by,deleted_at) values
          (${crypto.randomUUID()},${org},${id},${n},'{}',${person},${removed.includes(n) ? new Date().toISOString() : null})`;
      return id;
    };
    const text = { type: "text", blockKey: "intro/p1", quote: { exact: "Words", prefix: "a", suffix: "b" } };
    const dom = {
      type: "dom",
      path: "body>p",
      x: 0.1,
      y: 0.2,
      quote: { exact: "Words", prefix: "", suffix: "" },
    };
    let n = 0;
    const thread = async (
      artifactId: string,
      anchor: unknown,
      opened: number,
      movedFrom: number | null,
      now: number,
    ) => {
      const id = crypto.randomUUID();
      n += 1;
      await sql`insert into threads
        (id,artifact_id,org_id,n,page_key,anchor,created_version,moved_from_version,crop_key,author_person_id,author_name)
        values (${id},${artifactId},${org},${n},'plan',${JSON.stringify(anchor)}::jsonb,${now},${movedFrom},
          ${`crops/${id}.webp`},${person},'Author')`;
      await sql`insert into comments (id,thread_id,org_id,author_person_id,author_name,body,version) values
        (${crypto.randomUUID()},${id},${org},${person},'Author','Hi',${opened})`;
      return id;
    };
    // v1 is purged here; v2 is removed.
    const purged = await artifact("purged", [3, 4], [2]);
    const overwritten = await thread(purged, text, 1, 2, 3);
    const domOnce = await thread(purged, dom, 1, 1, 3);
    // Same version numbers, nothing purged.
    const kept = await artifact("kept", [3, 4], [1, 2]);
    const pending = await thread(kept, text, 1, 2, 3);
    const once = await thread(kept, dom, 2, 2, 3);
    const never = await thread(kept, text, 3, null, 3);
    // Opened on v1 and last moved off v4, both still there. v2 and v3 are purged, and were never its own.
    const between = await artifact("between", [5], [1, 4]);
    const skipped = await thread(between, text, 1, 4, 5);

    await runMigrations(database.url);
    const rows = await sql`select id, anchor, crop_key, moved_from_versions from threads`;
    const row = (id: string) => {
      const found = rows.find((entry) => entry.id === id);
      return {
        anchor: typeof found?.anchor === "string" ? JSON.parse(found.anchor) : found?.anchor,
        crop: found?.crop_key ?? null,
        versions: found?.moved_from_versions,
      };
    };
    expect(row(overwritten)).toEqual({
      anchor: { type: "block", blockKey: "intro/p1" },
      crop: null,
      versions: [1, 2],
    });
    expect(row(domOnce)).toEqual({
      anchor: { type: "dom", path: "body>p", x: 0.1, y: 0.2 },
      crop: null,
      versions: [1],
    });
    expect(row(pending)).toEqual({ anchor: text, crop: `crops/${pending}.webp`, versions: [1, 2] });
    expect(row(once)).toEqual({ anchor: dom, crop: `crops/${once}.webp`, versions: [2] });
    expect(row(never)).toEqual({ anchor: text, crop: `crops/${never}.webp`, versions: [] });
    expect(row(skipped)).toEqual({ anchor: text, crop: `crops/${skipped}.webp`, versions: [1, 4] });
  } finally {
    await sql.end();
    await database.drop();
    rmSync(previous, { recursive: true, force: true });
  }
}, 30_000);
