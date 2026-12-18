/**
 * `bun run db:generate [--name x]`: drizzle-kit generate, then keep only the newest snapshot.
 * drizzle-kit writes a full copy of the schema for every migration, but it only diffs against
 * the newest one, and the server only reads `_journal.json` and the SQL files.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const meta = join(root, "drizzle/meta");
const snapshotOf = (idx: number) => `${String(idx).padStart(4, "0")}_snapshot.json`;

/** The newest migration's snapshot, which drizzle-kit diffs against. */
function newestSnapshot() {
  const journal = JSON.parse(readFileSync(join(meta, "_journal.json"), "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  const last = journal.entries.at(-1);
  return last && { tag: last.tag, name: snapshotOf(last.idx) };
}

function fail(message: string): never {
  console.error(`db:generate: ${message}`);
  process.exit(1);
}

// Without it, drizzle-kit would diff against an older snapshot, or none, and write a migration
// that recreates tables that already exist.
const before = newestSnapshot();
if (before && !existsSync(join(meta, before.name)))
  fail(`${before.name} for ${before.tag} is missing. Restore it from git before generating.`);

const generate = Bun.spawnSync(["bunx", "drizzle-kit", "generate", ...process.argv.slice(2)], {
  cwd: root,
  stdio: ["inherit", "inherit", "inherit"],
});
if (generate.exitCode !== 0) process.exit(generate.exitCode ?? 1);

// drizzle-kit exits 0 even when it finds two snapshots with the same parent. Prune only when
// the snapshots on disk run in one line, so a collision stays visible to `drizzle-kit check`.
const after = newestSnapshot();
const snapshots = readdirSync(meta)
  .filter((name) => /^\d{4}_snapshot\.json$/.test(name))
  .sort();
if (!after || !existsSync(join(meta, after.name)))
  fail("the newest migration has no snapshot. Nothing was pruned.");
let parent: string | undefined;
for (const name of snapshots) {
  const { id, prevId } = JSON.parse(readFileSync(join(meta, name), "utf8")) as { id: string; prevId: string };
  if (parent && prevId !== parent)
    fail(
      `${name} does not follow the snapshot before it, which usually means two migrations collided. Nothing was pruned.`,
    );
  parent = id;
}
for (const name of snapshots) if (name !== after.name) rmSync(join(meta, name));
