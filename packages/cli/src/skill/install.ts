import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SKILL_FILES } from "../../../../skill/index.ts";
import { home } from "../config.ts";
import type { Output } from "../output.ts";
import { VERSION } from "../version.ts";

const FILES: Record<string, string> = { ...SKILL_FILES, ".version": `${VERSION}\n` };

export const skillDirs = () => ({
  claude: join(home(), ".claude/skills/artifacts"),
  codex: join(process.env.CODEX_HOME ?? join(home(), ".codex"), "skills/artifacts"),
  agents: join(home(), ".agents/skills/artifacts"),
});

/** Additional harnesses already present on this machine whose skill folders should stay in sync. */
export function detectedExtraSkillDirs(): string[] {
  const h = home();
  const candidates: string[] = [];
  for (const parent of [
    join(h, ".cursor/skills"),
    join(h, ".gemini/skills"),
    join(h, ".config/opencode/skills"),
    join(h, ".windsurf/skills"),
  ]) {
    if (existsSync(parent)) candidates.push(join(parent, "artifacts"));
  }
  const agRoot = join(h, ".t3/userdata/providers/antigravity");
  if (existsSync(agRoot)) {
    for (const entry of readdirSync(agRoot)) {
      const skillsDir = join(agRoot, entry, "config/skills");
      if (existsSync(skillsDir)) candidates.push(join(skillsDir, "artifacts"));
    }
  }
  return candidates;
}

const canonical = (dir: string) => {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
};

export function installSkill(targets: { claude?: boolean; codex?: boolean; agents?: boolean }, out: Output) {
  const dirs = skillDirs();
  const explicit = Boolean(targets.claude || targets.codex || targets.agents);
  const raw = explicit
    ? [
        ...(targets.claude ? [dirs.claude] : []),
        ...(targets.codex ? [dirs.codex] : []),
        ...(targets.agents ? [dirs.agents] : []),
      ]
    : [dirs.claude, dirs.codex, dirs.agents, ...detectedExtraSkillDirs()];
  const seen = new Set<string>();
  const chosen: string[] = [];
  for (const dir of raw) {
    const key = canonical(dir);
    if (seen.has(key)) continue;
    seen.add(key);
    chosen.push(dir);
  }
  for (const dir of chosen) {
    for (const [path, content] of Object.entries(FILES)) {
      const target = join(dir, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    out.say(`✓ ${dir}`);
  }
  return chosen;
}

export function skillCurrent(dir: string) {
  const marker = join(dir, ".version");
  return existsSync(marker) && readFileSync(marker, "utf8").trim() === VERSION;
}
