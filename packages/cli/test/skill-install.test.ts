import { expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { cli, sandbox } from "./sandbox.ts";

test("skill install syncs standard and detected harness folders without breaking symlinks", async () => {
  const box = sandbox();
  const cursorSkills = join(box.home, ".cursor/skills");
  const agSkills = join(box.home, ".t3/userdata/providers/antigravity/profile-1/config/skills");
  mkdirSync(cursorSkills, { recursive: true });
  mkdirSync(agSkills, { recursive: true });
  mkdirSync(join(box.home, ".claude/skills/artifacts"), { recursive: true });
  symlinkSync(join(box.home, ".claude/skills/artifacts"), join(agSkills, "artifacts"));

  const result = await cli(["skill", "install", "--json"], box.env);
  expect(result.code).toBe(0);
  const installed: string[] = JSON.parse(result.stdout).installed;
  expect(installed).toEqual([
    join(box.home, ".claude/skills/artifacts"),
    join(box.home, ".codex/skills/artifacts"),
    join(box.home, ".agents/skills/artifacts"),
    join(cursorSkills, "artifacts"),
  ]);
  expect(lstatSync(join(agSkills, "artifacts")).isSymbolicLink()).toBe(true);
  expect(existsSync(join(agSkills, "artifacts/SKILL.md"))).toBe(true);
  expect(existsSync(join(cursorSkills, "artifacts/references/types/docs.md"))).toBe(true);

  const skill = readFileSync(join(box.home, ".agents/skills/artifacts/SKILL.md"), "utf8");
  const microApps = readFileSync(join(box.home, ".agents/skills/artifacts/references/micro-apps.md"), "utf8");
  expect(skill).toContain("Do not replace a `--type` starter's `index.html`");
  expect(microApps).not.toContain("at most 480 px wide");
  expect(microApps).not.toContain("a prototype page has no comments");
});
