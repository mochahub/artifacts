import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { configDir, writePrivateFile } from "../config.ts";
import { CliError } from "../output.ts";

const Settings = z.object({
  server: z.string(),
  environmentId: z.string(),
  label: z.string(),
  projects: z.array(z.string()),
  connectorId: z.string().optional(),
  routerThreadId: z.string().optional(),
  jobProject: z.string().optional(),
});
export type ConnectorState = z.infer<typeof Settings>;

export const statePath = () => join(configDir(), "connector.json");

export function readState(path = statePath()): ConnectorState | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return Settings.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    throw new CliError(`Could not read connector state at ${path}.`);
  }
}

export function saveState(state: ConnectorState) {
  writePrivateFile(statePath(), JSON.stringify(state, null, 2));
}
