/**
 * `bun run db:generate [--name x]`: drizzle-kit generate, then keep only the newest snapshot.
 * drizzle-kit writes a full copy of the schema for every migration, but it only diffs against
 * the newest one, and the server only reads `_journal.json` and the SQL files.
 */
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const generate = Bun.spawnSync(["bunx", "drizzle-kit", "generate", ...process.argv.slice(2)], {
  cwd: join(import.meta.dir, ".."),
  stdio: ["inherit", "inherit", "inherit"],
});
if (generate.exitCode !== 0) process.exit(generate.exitCode ?? 1);

const meta = join(import.meta.dir, "../drizzle/meta");
const snapshots = readdirSync(meta)
  .filter((name) => /^\d{4}_snapshot\.json$/.test(name))
  .sort();
for (const name of snapshots.slice(0, -1)) rmSync(join(meta, name));
