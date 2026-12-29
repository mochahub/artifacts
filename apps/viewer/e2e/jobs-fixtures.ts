import type { AgentJob, Connector } from "@artifacts/schema";
import type { Page, TestInfo } from "@playwright/test";

/** Agent jobs (17) as the server would describe them. No machine here is real, and no T3 runs. */
export const agentJob = (state: AgentJob["state"], over: Partial<AgentJob> = {}): AgentJob => ({
  id: "00000000-0000-4000-8000-0000000000bb",
  kind: "delegate",
  state,
  machine: "MacBook",
  link: ["working", "stopped", "done"].includes(state) ? "https://t3.example.test/thread/1" : null,
  goal: "Fold the Q3 board notes into Plans, and cite them.",
  run: null,
  by: "Zahin",
  mine: true,
  at: "2026-01-01T00:00:00Z",
  error: state === "failed" ? "T3 on this machine doesn't offer Claude Opus 5.6." : null,
  ...over,
});

export const connector = (label: string, over: Partial<Connector> = {}): Connector => ({
  id: `connector-${label.toLowerCase().replaceAll(" ", "-")}`,
  environmentId: `environment-${label.toLowerCase().replaceAll(" ", "-")}`,
  label,
  platform: "darwin",
  version: "1.0.0",
  serverOrigin: "https://artifacts.example.test",
  projects: [{ id: "project-1", name: "Artifacts" }],
  online: true,
  lastSeenAt: "2026-01-01T00:00:00Z",
  runsJobs: true,
  first: false,
  ...over,
});

/** Light and dark pictures of a state, for a person to look at: only with E2E_SCREENS, and never in the repo. */
export async function screens(page: Page, info: TestInfo, name: string) {
  const dir = process.env.E2E_SCREENS;
  if (!dir) return;
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({
      animations: "disabled",
      path: `${dir}/${info.project.name}-${name}-${colorScheme}.png`,
    });
  }
}
