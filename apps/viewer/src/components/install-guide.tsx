import { useSignal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useId, useRef } from "preact/hooks";
import "./install-guide.css";

const REPO = "https://github.com/mochahub/artifacts";
const INSTALL = `curl -fsSL ${REPO}/releases/latest/download/install.sh | sh`;
const CLAUDE_WEB =
  "https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp";
const CHATGPT = "https://developers.openai.com/plugins/deploy/connect-chatgpt";

const json = (key: string, server: Record<string, string>) =>
  JSON.stringify({ [key]: { artifacts: server } }, null, 2);

type Agent = {
  name: string;
  docs: string;
  skill: { command: string } | { folder: string };
  config: (url: string) => string;
  setup: ComponentChildren;
  signIn: ComponentChildren;
};

const AGENTS: Agent[] = [
  {
    name: "Claude Code",
    docs: "https://code.claude.com/docs/en/mcp",
    skill: { command: "artifacts skill install --claude" },
    config: (url) => `claude mcp add --transport http --scope user artifacts ${url}`,
    setup: "Run this in your terminal to add the server for your user.",
    signIn: (
      <>
        In Claude Code, run <b>/mcp</b>, select Artifacts and choose Authenticate.
      </>
    ),
  },
  {
    name: "Codex CLI",
    docs: "https://developers.openai.com/codex/mcp",
    skill: { folder: "~/.agents/skills/artifacts/" },
    config: (url) => `codex mcp add artifacts --url ${url}\ncodex mcp login artifacts`,
    setup: "Run these commands in your terminal to add the server and sign in.",
    signIn: "In the browser, sign in to Artifacts and approve access.",
  },
  {
    name: "Cursor",
    docs: "https://cursor.com/docs/context/mcp",
    skill: { folder: "~/.cursor/skills/artifacts/" },
    config: (url) => json("mcpServers", { url }),
    setup: (
      <>
        Add this to <b>~/.cursor/mcp.json</b>. If the file already has servers, merge the Artifacts entry.
      </>
    ),
    signIn: "In Cursor’s MCP settings, connect Artifacts and follow the browser sign-in.",
  },
  {
    name: "Gemini CLI",
    docs: "https://geminicli.com/docs/tools/mcp-server/",
    skill: { command: `gemini skills install ${REPO}.git --path skill` },
    config: (url) => json("mcpServers", { httpUrl: url }),
    setup: (
      <>
        Add this to <b>~/.gemini/settings.json</b>. Merge the Artifacts entry into any existing servers.
      </>
    ),
    signIn: (
      <>
        In Gemini CLI, run <b>/mcp auth artifacts</b> and follow the browser sign-in.
      </>
    ),
  },
  {
    name: "GitHub Copilot in VS Code",
    docs: "https://code.visualstudio.com/docs/copilot/reference/mcp-configuration",
    skill: { folder: ".github/skills/artifacts/" },
    config: (url) => json("mcpServers", { type: "http", url }),
    setup: (
      <>
        Add this to <b>.mcp.json</b> in the workspace root. Merge the Artifacts entry into any existing
        servers.
      </>
    ),
    signIn:
      "In Copilot Chat, open Chat Customizations, then MCP Servers. Choose Authenticate for Artifacts when prompted.",
  },
  {
    name: "Windsurf",
    docs: "https://docs.devin.ai/windsurf/plugins/cascade/mcp",
    skill: { folder: ".windsurf/skills/artifacts/" },
    config: (url) => json("mcpServers", { serverUrl: url }),
    setup: (
      <>
        In Cascade’s MCP menu, choose Open MCP config file. Merge this into <b>mcp_config.json</b>.
      </>
    ),
    signIn: "Return to Cascade’s MCP menu, connect Artifacts and follow the browser sign-in.",
  },
  {
    name: "OpenCode",
    docs: "https://opencode.ai/docs/mcp-servers/",
    skill: { folder: "~/.config/opencode/skills/artifacts/" },
    config: (url) =>
      JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          mcp: { servers: { artifacts: { type: "remote", url } } },
        },
        null,
        2,
      ),
    setup: (
      <>
        Add this to <b>opencode.json</b> in your project. Merge the Artifacts entry into{" "}
        <code>mcp.servers</code>.
      </>
    ),
    signIn: (
      <>
        In OpenCode, run <b>/mcps</b>, select Artifacts and follow the browser sign-in.
      </>
    ),
  },
];

const TABS = [...AGENTS.map(({ name }) => name), "Claude.ai and ChatGPT"];

function Snippet({ text, label }: { text: string; label: string }) {
  const status = useSignal("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      status.value = "Copied";
    } catch {
      status.value = "Select and copy the text manually.";
    }
  }
  return (
    <div class="guide-snippet">
      <div class="guide-snippet-bar">
        <span role="status">{status.value}</span>
        <button class="guide-copy" type="button" aria-label={`Copy ${label}`} onClick={copy}>
          Copy
        </button>
      </div>
      <pre>
        <code>{text}</code>
      </pre>
    </div>
  );
}

function Step({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{children}</td>
    </tr>
  );
}

function LocalSteps({ agent, origin, url }: { agent: Agent; origin: string; url: string }) {
  return (
    <>
      <Step label="Install the CLI">
        Run this on the machine where your agent works.
        <Snippet label="CLI install command" text={INSTALL} />
      </Step>
      <Step label="Add the skill">
        {"command" in agent.skill ? (
          <>
            Install the Artifacts skill and its references.
            <Snippet label="skill install command" text={agent.skill.command} />
          </>
        ) : (
          <>
            Copy the contents of the <a href={`${REPO}/tree/main/skill`}>Artifacts skill folder</a> into{" "}
            <b>{agent.skill.folder}</b>, including SKILL.md and the references folder.
          </>
        )}
      </Step>
      <Step label="Connect MCP">
        {agent.setup}
        <Snippet label="MCP configuration" text={agent.config(url)} />
        <p>{agent.signIn}</p>
      </Step>
      <Step label="Sign in to the CLI">
        To publish from the terminal, sign in to this server from your machine too.
        <Snippet label="CLI sign-in command" text={`artifacts login ${origin}`} />
      </Step>
    </>
  );
}

function RemoteSteps({ url }: { url: string }) {
  return (
    <>
      <Step label="Copy the server URL">
        Publish text articles and read or reply to comments through this connector. The server must be
        reachable over public HTTPS.
        <Snippet label="server URL" text={url} />
      </Step>
      <Step label="Claude.ai">
        Open Customize, then Connectors. Choose Add custom connector, paste the URL and select OAuth with
        automatic registration. Name it Artifacts, add it, then choose Connect.
      </Step>
      <Step label="ChatGPT">
        In <a href="https://chatgpt.com/plugins">ChatGPT Plugins</a>, choose Add custom MCP server. Name it
        Artifacts, paste the URL, choose OAuth and select Create as a plugin.
      </Step>
      <Step label="Approve access">
        Sign in to your Artifacts account when prompted and select Connect on the permissions screen. Then
        enable Artifacts in your conversation.
      </Step>
    </>
  );
}

export function InstallGuide() {
  const id = useId();
  const tabList = useRef<HTMLDivElement>(null);
  const selected = useSignal(0);
  const active = selected.value;
  const agent = AGENTS[active];
  const origin = window.location.origin;
  const url = new URL("/api/mcp", origin).href;

  return (
    <section class="install-guide" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>Connect an agent</h2>
      <div class="guide-tabs" role="tablist" aria-label="Agents" ref={tabList}>
        {TABS.map((name, index) => (
          <button
            key={name}
            id={`${id}-tab-${index}`}
            type="button"
            role="tab"
            aria-selected={active === index}
            aria-controls={`${id}-panel`}
            tabIndex={active === index ? 0 : -1}
            onClick={() => {
              selected.value = index;
            }}
            onKeyDown={(event) => {
              const last = TABS.length - 1;
              const next = {
                ArrowLeft: index === 0 ? last : index - 1,
                ArrowRight: index === last ? 0 : index + 1,
                Home: 0,
                End: last,
              }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              selected.value = next;
              tabList.current?.querySelectorAll("button")[next]?.focus();
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${active}`}>
        <table class="guide-steps" aria-label={`${TABS[active]} setup`}>
          <tbody key={active}>
            {agent ? <LocalSteps agent={agent} origin={origin} url={url} /> : <RemoteSteps url={url} />}
          </tbody>
        </table>
        <p class="guide-docs fn">
          {agent ? (
            <a href={agent.docs}>{agent.name} MCP docs</a>
          ) : (
            <>
              <a href={CLAUDE_WEB}>Claude connector docs</a>
              <a href={CHATGPT}>ChatGPT plugin docs</a>
            </>
          )}
        </p>
      </div>
    </section>
  );
}
