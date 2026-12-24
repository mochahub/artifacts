import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CliError } from "./output.ts";

export type ServerEntry = {
  url: string;
  name: string;
  default?: boolean;
  railway?: { projectId: string; service: string; environment?: string };
  docker?: { dir: string };
};
export type Config = { servers: ServerEntry[] };

export const home = () => process.env.HOME ?? homedir();
export const configDir = () => join(process.env.XDG_CONFIG_HOME ?? join(home(), ".config"), "artifacts");
const configPath = () => join(configDir(), "config.json");

export function readConfig(): Config {
  if (!existsSync(configPath())) return { servers: [] };
  return JSON.parse(readFileSync(configPath(), "utf8")) as Config;
}

/** Atomic, so a crash can't leave half a config. */
export function writePrivateFile(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, content, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
}

export const writeConfig = (config: Config) =>
  writePrivateFile(configPath(), JSON.stringify(config, null, 2));

export function saveServer(entry: ServerEntry) {
  const config = readConfig();
  const rest = config.servers.filter((server) => server.url !== entry.url);
  const previous = config.servers.find((server) => server.url === entry.url);
  writeConfig({
    servers: [
      ...rest.map((server) => ({ ...server, default: false })),
      // A server set up here names itself (setup saves the hostname first, then "artifacts" with its
      // Railway details). After that the name stays: railwayDir is named after it, so a later `login`
      // saving the hostname mustn't rename it and point domain and upgrade at an unlinked folder.
      {
        ...previous,
        ...entry,
        name: entry.railway || entry.docker ? entry.name : (previous?.name ?? entry.name),
        default: true,
      },
    ],
  });
}

/** Plain http is fine only to this machine itself, where nothing crosses a network (07). */
const isLoopback = (hostname: string) =>
  hostname === "localhost" ||
  hostname === "127.0.0.1" ||
  hostname === "[::1]" ||
  hostname.endsWith(".localhost");

export function isSecure(url: string) {
  const { protocol, hostname } = new URL(url);
  return protocol === "https:" || (protocol === "http:" && isLoopback(hostname));
}

/** Raised for a server address the CLI won't send a password or token to. */
export class InsecureServerError extends CliError {}

/**
 * A password or token only ever goes over HTTPS, or to this machine. Every server address passes
 * through here, whether it was typed, set in the environment, or stored in the config by an older CLI.
 */
export function requireHttps(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol === "http:" && !isSecure(url)) {
    throw new InsecureServerError(
      `The CLI only signs in over HTTPS, and ${parsed.origin} is plain http: put a reverse proxy in front of the server (the README's HTTPS section shows how) and use its https:// address.`,
    );
  }
  return url;
}

export const normalizeUrl = (url: string) => {
  let parsed: URL;
  try {
    parsed = new URL(url.includes("://") ? url : `https://${url}`);
  } catch {
    throw new CliError(`"${url}" isn't a URL.`);
  }
  // A file: or custom scheme has the origin "null", which is not a server.
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new CliError(`"${url}" isn't a web address. Use https://.`);
  }
  return requireHttps(parsed.origin);
};

/** ARTIFACTS_URL, then the default server in config, then the first one; null with none (07). */
export function defaultServer(): string | null {
  if (process.env.ARTIFACTS_URL) return normalizeUrl(process.env.ARTIFACTS_URL);
  const servers = readConfig().servers;
  const chosen = servers.find((server) => server.default) ?? servers[0];
  return chosen ? requireHttps(chosen.url) : null;
}

/** --server, else the default server (07). */
export function pickServer(option?: string): string {
  if (option) {
    const named = readConfig().servers.find((server) => server.name === option || server.url === option);
    return named ? requireHttps(named.url) : normalizeUrl(option);
  }
  const url = defaultServer();
  if (!url)
    throw new CliError(
      "No server yet. Run artifacts login <url> to use one your team has, or artifacts setup to start one.",
    );
  return url;
}
