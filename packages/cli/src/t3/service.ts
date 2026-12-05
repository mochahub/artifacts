import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { home, writePrivateFile } from "../config.ts";
import { CliError } from "../output.ts";

const LABEL = "com.mochahub.artifacts-connector";
const UNIT = "artifacts-connector.service";

const xml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export function launchAgent(args: string[], log: string, env: Record<string, string> = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((arg) => `    <string>${xml(arg)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env)
  .map(([key, value]) => `    <key>${xml(key)}</key><string>${xml(value)}</string>`)
  .join("\n")}
  </dict>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

const unitArg = (arg: string) => JSON.stringify(arg.replaceAll("%", "%%"));

export function systemdUnit(args: string[], env: Record<string, string> = {}) {
  return `[Unit]
Description=Artifacts T3 connector
After=network.target

[Service]
ExecStart=:${args.map(unitArg).join(" ")}
${Object.entries(env)
  .map(([key, value]) => `Environment=${unitArg(`${key}=${value}`)}\n`)
  .join("")}Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;
}

export function serviceCommand() {
  const script = process.argv[1] ?? "";
  const self =
    /\.(ts|js)$/.test(script) && !script.startsWith("/$bunfs")
      ? [process.execPath, resolve(script)]
      : [process.execPath];
  return [...self, "connect", "t3", "--foreground"];
}

function invoke(args: string[], required = true) {
  const result = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  if (required && !result.success) {
    throw new CliError(
      `${args[0]} could not manage the connector service: ${result.stderr.toString().trim()}`,
    );
  }
  return result;
}

export function connectorService() {
  const mac = process.platform === "darwin";
  if (!mac && process.platform !== "linux")
    throw new CliError("Connector services require macOS or Linux. Use --foreground on this platform.");
  const path = mac
    ? join(home(), "Library", "LaunchAgents", `${LABEL}.plist`)
    : join(process.env.XDG_CONFIG_HOME ?? join(home(), ".config"), "systemd", "user", UNIT);
  const domain = `gui/${process.getuid?.()}`;
  const target = `${domain}/${LABEL}`;
  const systemctl = (...args: string[]) => ["systemctl", "--user", ...args];
  const loaded = () => {
    if (mac) return invoke(["launchctl", "print", target], false).success;
    const result = invoke(systemctl("show", "--property=LoadState", "--value", UNIT), false);
    return result.success && result.stdout.toString().trim() === "loaded";
  };

  return {
    path,
    loaded,
    install(args: string[], env: Record<string, string>) {
      if (mac) {
        const log = join(home(), "Library", "Logs", "artifacts-connector.log");
        mkdirSync(dirname(log), { recursive: true });
        if (loaded()) {
          invoke(["launchctl", "bootout", target]);
          // bootout returns before launchd lets go of the label; bootstrapping too soon fails with error 5.
          for (let tries = 0; tries < 50 && loaded(); tries++) Bun.sleepSync(100);
        }
        writePrivateFile(path, launchAgent(args, log, env));
        if (!invoke(["launchctl", "bootstrap", domain, path], false).success) {
          Bun.sleepSync(1_000);
          invoke(["launchctl", "bootstrap", domain, path]);
        }
      } else {
        writePrivateFile(path, systemdUnit(args, env));
        invoke(systemctl("daemon-reload"));
        invoke(systemctl("enable", UNIT));
        invoke(systemctl("restart", UNIT));
      }
    },
    uninstall() {
      if (mac) {
        if (loaded()) invoke(["launchctl", "bootout", target]);
      } else if (existsSync(path) || loaded()) {
        invoke(systemctl("disable", "--now", UNIT));
      }
      if (existsSync(path)) {
        rmSync(path);
        if (!mac) invoke(systemctl("daemon-reload"));
      }
    },
  };
}
