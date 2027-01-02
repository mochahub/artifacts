import { type Command, command } from "../command.ts";

/** Every command takes these. A command's own option of the same name replaces it, as `--version <n>` does. */
export const GLOBAL_OPTIONS = {
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const;

const server = { server: { type: "string" } } as const;
const version = { version: { type: "string" } } as const;
const paging = { limit: { type: "string" }, cursor: { type: "string" } } as const;
const where = { repo: { type: "string" }, here: { type: "boolean" } } as const;
const trustedOrigin = { "trusted-origin": { type: "string", multiple: true } } as const;

/** The commands (07), in the order `artifacts --help` lists them. */
const COMMANDS: Command[] = [
  command({
    name: "wiki",
    usage: [
      "wiki create <slug> [--name <name>] [--only-me | --team <slug>]",
      "wiki show <slug> [--json]",
      "wiki links <project/slug> [--json]",
      "wiki list [--json]",
      "wiki export <wiki> <dir>",
    ],
    help: [
      "artifacts wiki create <slug> [--name <name>] [--only-me | --team <slug>]",
      "artifacts wiki show <slug> [--json]",
      "artifacts wiki links <project/slug> [--json]",
      "artifacts wiki list [--json]",
      "artifacts wiki export <wiki> <dir>",
    ],
    args: ["sub", "target", "dir"],
    options: {
      name: { type: "string" },
      personal: { type: "boolean" },
      "only-me": { type: "boolean" },
      team: { type: "string" },
      ...server,
    },
    run: async (input, out) => (await import("./wiki.ts")).wikiCommand(input, out),
  }),
  command({
    name: "page",
    usage: [
      "page read <project/slug> [--draft | --latest] [--cursor <c>]",
      "page edit <project/slug> --ops <file.json> | --replace <id> --base <hash> --file <md> | --insert-after <id|start> --file <md> | --delete <id> --base <hash> [--suggest] [--checkpoint] [--note <text>] [--source <slug>]… [--fixes <n,…>] [--run <id>]",
      "page suggest <project/slug> --ops <file.json> | --replace <id> --base <hash> --file <md> | --insert-after <id|start> --file <md> | --delete <id> --base <hash> [--note <text>] [--source <slug>]… [--fixes <n,…>] [--run <id>]",
      "page save <project/slug> [--name <name>] [--message <text>]",
      "page suggestions <project/slug> [--status <s>] [--run <id>] [--cursor <c>]",
      "page delegate <project/slug> --goal <text> | --finish <run> [--message <text>] | --cancel <run>",
      "page export <project/slug> [--version <n> | --draft] [-o <file>]",
      "page create <wiki>/<slug> --title <text> --summary <text> --file <md> [--tag <t>]… [--role page|source] [--source <slug>]… [--origin <url>] [--untrusted] [-m <message>]",
    ],
    help: [
      "artifacts page read <project/slug> [--draft | --latest] [--cursor <c>]",
      "artifacts page edit <project/slug> --ops <file.json> [--suggest] [--checkpoint] [--note <text>]",
      "                    [--source <slug>]… [--fixes <n,…>] [--run <id>]",
      "artifacts page edit | suggest <project/slug> --replace <id> --base <hash> --file <md>",
      "                    | --insert-after <id|start> --file <md> | --delete <id> --base <hash>",
      "artifacts page suggest <project/slug> --ops <file.json> [--note <text>] [--source <slug>]…",
      "artifacts page save <project/slug> [--name <name>] [--message <text>]",
      "artifacts page suggestions <project/slug> [--status <s>] [--run <id>]",
      "artifacts page delegate <project/slug> --goal <text> | --finish <run> [--message <text>] | --cancel <run>",
      "artifacts page export <project/slug> [--version <n> | --draft] [-o <file>]",
      "artifacts page create <wiki>/<slug> --title <text> --summary <text> --file <md> [--tag <t>]…",
      "                      [--role page|source] [--source <slug>]… [--origin <url>] [--untrusted] [-m <message>]",
    ],
    args: ["sub", "target"],
    options: {
      draft: { type: "boolean" },
      latest: { type: "boolean" },
      cursor: { type: "string" },
      ops: { type: "string" },
      suggest: { type: "boolean" },
      checkpoint: { type: "boolean" },
      note: { type: "string" },
      source: { type: "string", multiple: true },
      fixes: { type: "string" },
      run: { type: "string" },
      replace: { type: "string" },
      base: { type: "string" },
      file: { type: "string" },
      "insert-after": { type: "string" },
      delete: { type: "string" },
      name: { type: "string" },
      message: { type: "string", short: "m" },
      status: { type: "string" },
      goal: { type: "string" },
      finish: { type: "string" },
      cancel: { type: "string" },
      ...version,
      out: { type: "string", short: "o" },
      title: { type: "string" },
      summary: { type: "string" },
      tag: { type: "string", multiple: true },
      role: { type: "string" },
      origin: { type: "string" },
      untrusted: { type: "boolean" },
      ...server,
    },
    run: async (input, out) => (await import("./page.ts")).pageCommand(input, out),
  }),
  command({
    name: "board",
    usage: [
      "board read <project/slug> [--draft | --version <n>] [--cursor <c> | --all] [--text]",
      "board edit <project/slug> --ops <file.json|-> [--epoch <n>] [--request-id <uuid>] [--suggest] [--checkpoint] [--note <text>] [--source <slug>]… [--fixes <n,…>] [--run <id>] [--agent <name>]",
      "board suggest <project/slug> --ops <file.json|-> [--epoch <n>] [--request-id <uuid>] [--note <text>] [--source <slug>]… [--fixes <n,…>] [--run <id>] [--agent <name>]",
      "board place-frame <project/slug> --frame <key> (--near <object> | --region <x,y,w,h>) [--side right|below|left|above] [--gap <px>] [--suggest | --checkpoint] [--note <text>] [--request-id <uuid>] [--run <id>] [--agent <name>]",
      "board save <project/slug> [--epoch <n>] [--name <name>] [-m <message>]",
      "board suggestions <project/slug> [--status <s> | --preview <id>] [--cursor <c>]",
      "board delegate <project/slug> --goal <text> [--agent <name>] | --finish <run> [-m <message>] | --cancel <run>",
      "board create <wiki>/<slug> --title <text> --summary <text> [--tags <a,b>] [--sources <a,b>]",
      "board asset add <project/slug> <file>",
      "board export <project/slug> <dir> [--version <n>]",
    ],
    help: [
      "artifacts board read <project/slug> [--draft | --version <n>] [--cursor <c> | --all] [--text]",
      "artifacts board edit | suggest <project/slug> --ops <file.json|-> [--epoch <n>] [--request-id <uuid>]",
      "                     [--checkpoint] [--note <text>] [--source <slug>]… [--fixes <n,…>] [--run <id>]",
      "artifacts board place-frame <project/slug> --frame <key> (--near <object> | --region <x,y,w,h>)",
      "                           [--side right|below|left|above] [--gap <px>] [--suggest | --checkpoint]",
      "artifacts board save <project/slug> [--epoch <n>] [--name <name>] [-m <message>]",
      "artifacts board suggestions <project/slug> [--status <s> | --preview <id>] [--cursor <c>]",
      "artifacts board delegate <project/slug> --goal <text> | --finish <run> [-m <message>] | --cancel <run>",
      "artifacts board create <wiki>/<slug> --title <text> --summary <text> [--tags <a,b>] [--sources <a,b>]",
      "artifacts board asset add <project/slug> <file>",
      "artifacts board export <project/slug> <dir> [--version <n>]",
    ],
    args: ["sub", "target", "third", "fourth"],
    options: {
      draft: { type: "boolean" },
      ...version,
      cursor: { type: "string" },
      all: { type: "boolean" },
      text: { type: "boolean" },
      ops: { type: "string" },
      epoch: { type: "string" },
      "request-id": { type: "string" },
      suggest: { type: "boolean" },
      checkpoint: { type: "boolean" },
      note: { type: "string" },
      source: { type: "string", multiple: true },
      fixes: { type: "string" },
      run: { type: "string" },
      agent: { type: "string" },
      frame: { type: "string" },
      near: { type: "string" },
      region: { type: "string" },
      side: { type: "string" },
      gap: { type: "string" },
      name: { type: "string" },
      message: { type: "string", short: "m" },
      status: { type: "string" },
      preview: { type: "string" },
      goal: { type: "string" },
      finish: { type: "string" },
      cancel: { type: "string" },
      title: { type: "string" },
      summary: { type: "string" },
      tags: { type: "string" },
      sources: { type: "string" },
      ...server,
    },
    run: async (input, out) => (await import("./board.ts")).boardCommand(input, out),
  }),
  command({
    name: "setup",
    usage:
      "setup [<url>] [--docker [--dir <path>] [--image <ref>] [--port <n>]] [--org <name>] [--name <you>] [--email <you>] [--no-skill] [--stageshow]",
    help: [
      "artifacts setup [<url>] [--docker [--dir <path>] [--image <ref>] [--port <n>]]",
      "                [--org <name>] [--name <you>] [--email <you>] [--no-skill] [--stageshow]",
    ],
    args: ["url"],
    options: {
      docker: { type: "boolean" },
      dir: { type: "string" },
      image: { type: "string" },
      port: { type: "string" },
      org: { type: "string" },
      name: { type: "string" },
      email: { type: "string" },
      "no-skill": { type: "boolean" },
      stageshow: { type: "boolean" },
    },
    run: async (input, out) => (await import("./setup.ts")).setup(input, out),
  }),
  command({
    name: "login",
    usage: "login [<url>]",
    help: ["artifacts login [<url>] | logout | whoami"],
    args: ["url"],
    options: server,
    run: async (input, out) => (await import("./account.ts")).loginCommand(input, out),
  }),
  command({
    name: "logout",
    usage: "logout",
    help: null,
    options: server,
    run: async (input, out) => (await import("./account.ts")).logout(input, out),
  }),
  command({
    name: "whoami",
    usage: "whoami",
    help: null,
    options: server,
    run: async (input, out) => (await import("./account.ts")).whoami(input, out),
  }),
  command({
    name: "recover",
    usage: "recover <url> [--email <owner>]",
    args: ["url"],
    options: { email: { type: "string" } },
    run: async (input, out) => (await import("./account.ts")).recover(input, out),
  }),
  command({
    name: "doctor",
    usage: "doctor",
    options: server,
    run: async (input, out) => (await import("./doctor.ts")).doctor(input, out),
  }),
  command({
    name: "upgrade",
    usage: "upgrade [--server] [--to <version>]",
    // Here --server means "the server too", so it names no server.
    options: { server: { type: "boolean" }, to: { type: "string" } },
    run: async (input, out) => (await import("./operate.ts")).upgradeCommand(input, out),
  }),
  command({
    name: "domain",
    usage: "domain add <domain> | list",
    args: ["sub", "domain"],
    options: server,
    run: async (input, out) => (await import("./operate.ts")).domainCommand(input, out),
  }),
  command({
    name: "init",
    usage:
      "init [<slug>] [--project <slug>] [--slug <slug>] [--kind canvas|article|prototype | --template <name> | --type <type>] [--in-repo]",
    help: [
      "artifacts init [<slug>] [--project <slug>] [--slug <slug>] [--in-repo]",
      "               [--kind canvas|article|prototype | --template <name> | --type <type>]",
      "Types: docs, slides, sheets, design, data, whiteboard",
    ],
    args: ["slug"],
    options: {
      project: { type: "string" },
      slug: { type: "string" },
      kind: { type: "string" },
      template: { type: "string" },
      type: { type: "string" },
      "in-repo": { type: "boolean" },
    },
    run: async (input, out) => (await import("./write.ts")).initCommand(input, out),
  }),
  command({
    name: "lint",
    usage: "lint [<slug>] [--trusted-origin <origin>]…",
    help: ["artifacts lint | render [<slug>] [--trusted-origin <origin>]…"],
    args: ["slug"],
    options: trustedOrigin,
    run: async (input, out) => (await import("./write.ts")).lintCommand(input, out),
  }),
  command({
    name: "render",
    usage: "render [<slug>] [--trusted-origin <origin>]…",
    help: null,
    args: ["slug"],
    options: trustedOrigin,
    run: async (input, out) => (await import("./write.ts")).renderCommand(input, out),
  }),
  command({
    name: "publish",
    usage:
      "publish [<slug>] [-m <message>] [--name <label>] [--note <frame>=<text>] [--trusted-origin <origin>]…",
    args: ["slug"],
    options: {
      message: { type: "string", short: "m" },
      name: { type: "string" },
      note: { type: "string", multiple: true },
      origin: { type: "string" },
      ...trustedOrigin,
      ...server,
    },
    run: async (input, out) => (await import("./write.ts")).publishCommand(input, out),
  }),
  command({
    name: "search",
    usage: "search <words> [--project <slug>] [--repo <remote>] [--here] [--limit <n>] [--cursor <c>]",
    words: true,
    options: { project: { type: "string" }, ...where, ...paging, ...server },
    run: async (input, out) => (await import("./library.ts")).searchCommand(input, out),
  }),
  command({
    name: "list",
    usage: "list [<project>[/<slug>[/<page>]]] [--repo <remote>] [--here] [--limit <n>] [--cursor <c>]",
    args: ["path"],
    options: { ...where, ...paging, ...server },
    run: async (input, out) => (await import("./library.ts")).listCommand(input, out),
  }),
  command({
    name: "read",
    usage: "read <project>/<slug> [--page <key>] [--version <n>] [--cursor <c>] [--chars <n>]",
    args: ["target"],
    options: {
      page: { type: "string" },
      ...version,
      cursor: { type: "string" },
      chars: { type: "string" },
      ...server,
    },
    run: async (input, out) => (await import("./library.ts")).readCommand(input, out),
  }),
  command({
    name: "view",
    usage:
      "view <project>/<slug> [--page <key>] [--frame <key>] [--size thumb|1x|2x] [--version <n>] [--out <file>]",
    args: ["target"],
    options: {
      page: { type: "string" },
      frame: { type: "string" },
      size: { type: "string" },
      ...version,
      out: { type: "string" },
      ...server,
    },
    run: async (input, out) => (await import("./library.ts")).viewCommand(input, out),
  }),
  command({
    name: "pull",
    usage: "pull <project>/<slug> [--version <n>] [--dir <path>] [--force]",
    args: ["target"],
    options: { ...version, dir: { type: "string" }, force: { type: "boolean" }, ...server },
    run: async (input, out) => (await import("./library.ts")).pullCommand(input, out),
  }),
  command({
    name: "cover",
    usage: "cover refresh <project>/<slug> [--version <n>]",
    args: ["sub", "target"],
    options: { ...version, ...server },
    run: async (input, out) => (await import("./cover.ts")).coverCommand(input, out),
  }),
  command({
    name: "export",
    usage: "export <project> [--dir <path>]",
    args: ["project"],
    options: { dir: { type: "string" }, ...server },
    run: async (input, out) => (await import("./library.ts")).exportCommand(input, out),
  }),
  command({
    name: "brand",
    usage: "brand [show] | prompt | preview <file> | propose <file>",
    args: ["sub", "file"],
    options: server,
    run: async (input, out) => (await import("./brand.ts")).brandCommand(input, out),
  }),
  command({
    name: "open",
    usage: "open [<project>/<slug>] [--version <n>] [--page <key>]",
    args: ["target"],
    options: { ...version, page: { type: "string" }, ...server },
    run: async (input, out) => (await import("./write.ts")).openCommand(input, out),
  }),
  command({
    name: "status",
    usage: "status [<project>/<slug>]",
    args: ["target"],
    options: server,
    run: async (input, out) => (await import("./review.ts")).statusCommand(input, out),
  }),
  command({
    name: "comments",
    usage: "comments [<project>/<slug>] [--open|--fixed|--all] [--page <key>]",
    args: ["target"],
    options: {
      open: { type: "boolean" },
      fixed: { type: "boolean" },
      all: { type: "boolean" },
      page: { type: "string" },
      ...server,
    },
    run: async (input, out) => (await import("./review.ts")).commentsCommand(input, out),
  }),
  command({
    name: "reply",
    usage: 'reply <n> "<text>" [--fixed]',
    args: ["n", "text"],
    options: { fixed: { type: "boolean" }, ...server },
    run: async (input, out) => (await import("./review.ts")).replyCommand(input, out),
  }),
  command({
    name: "skill",
    usage: "skill install [--claude] [--codex] [--agents] [--stageshow]",
    args: ["sub"],
    options: {
      claude: { type: "boolean" },
      codex: { type: "boolean" },
      agents: { type: "boolean" },
      stageshow: { type: "boolean" },
    },
    run: async (input, out) => (await import("./skill.ts")).skillCommand(input, out),
  }),
  command({
    name: "org",
    usage: [
      "org invite <email> [--role member|reviewer|admin]",
      "org reset-link <email>",
      "org trusted-origins [list | add <origin> | remove <origin>]",
    ],
    help: [
      "artifacts org invite <email> [--role member|reviewer|admin] | org reset-link <email>",
      "artifacts org trusted-origins [list | add <origin> | remove <origin>]",
    ],
    args: ["sub", "arg", "value"],
    options: { role: { type: "string" }, ...server },
    run: async (input, out) => (await import("./people.ts")).orgCommand(input, out),
  }),
  command({
    name: "dev",
    usage: "dev [<slug>] [--port 4321] [--trusted-origin <origin>]…",
    args: ["slug"],
    options: { port: { type: "string" }, ...trustedOrigin },
    run: async (input, out) => (await import("./dev.ts")).devCommand(input, out),
  }),
  command({
    name: "mcp",
    usage: "mcp | mcp install [--claude] [--codex] [--token-env <name>]",
    args: ["sub"],
    options: {
      claude: { type: "boolean" },
      codex: { type: "boolean" },
      "token-env": { type: "string" },
      ...server,
    },
    run: async (input, out) => {
      if (input.args.sub === "install") return (await import("./connect.ts")).mcpInstall(input, out);
      if (input.args.sub) throw input.usage();
      return (await import("./mcp.ts")).mcpCommand();
    },
  }),
  command({
    name: "connect",
    usage: "connect t3 [--label <name>] [--project <path>]... [--foreground | --status | --uninstall]",
    args: ["sub"],
    options: {
      label: { type: "string" },
      project: { type: "string", multiple: true },
      foreground: { type: "boolean" },
      status: { type: "boolean" },
      uninstall: { type: "boolean" },
      ...server,
    },
    run: async (input, out) => (await import("./connect.ts")).connectT3(input, out),
  }),
  command({
    name: "pack",
    usage:
      "pack [<slug>] [-m <message>] [--name <label>] [--trusted-origin <origin>]… | pack [<slug>] --upload <plan>",
    args: ["slug"],
    options: {
      message: { type: "string", short: "m" },
      name: { type: "string" },
      upload: { type: "string" },
      ...trustedOrigin,
    },
    run: async (input, out) => (await import("./pack.ts")).packCommand(input, out),
  }),
  command({
    name: "data",
    usage: ["data ls | get <key> | export | clear [--scope shared|me]", "data get <key> [--scope shared|me]"],
    args: ["sub", "key"],
    options: { scope: { type: "string" }, ...server },
    run: async (input, out) => (await import("./data.ts")).dataCommand(input, out),
  }),
  command({
    name: "logs",
    usage: "logs [--follow] [--version <n>]",
    options: { follow: { type: "boolean" }, ...version, ...server },
    run: async (input, out) => (await import("./data.ts")).logsCommand(input, out),
  }),
  command({
    name: "visibility",
    usage: "visibility org|me [<project>/<slug>]",
    args: ["value", "target"],
    options: server,
    run: async (input, out) => (await import("./people.ts")).visibilityCommand(input, out),
  }),
  command({
    name: "versions",
    usage: ["versions", 'versions name <n> "<label>"'],
    help: ['artifacts versions | versions name <n> "<label>" | diff <a> <b> | restore <n>'],
    args: ["sub", "n", "label"],
    options: server,
    run: async (input, out) => (await import("./review.ts")).versionsCommand(input, out),
  }),
  command({
    name: "diff",
    usage: "diff <a> <b>",
    help: null,
    args: ["a", "b"],
    options: server,
    run: async (input, out) => (await import("./review.ts")).diffCommand(input, out),
  }),
  command({
    name: "restore",
    usage: "restore <n>",
    help: null,
    args: ["n"],
    options: server,
    run: async (input, out) => (await import("./review.ts")).restoreCommand(input, out),
  }),
  command({
    name: "archive",
    usage: "archive [<project>/<slug>] [--undo]",
    args: ["target"],
    options: { undo: { type: "boolean" }, ...server },
    run: async (input, out) => (await import("./review.ts")).archiveCommand(input, out),
  }),
  command({
    name: "delete",
    usage: "delete [<project>/<slug>] [--version <n>]",
    help: ["artifacts delete | undelete [<project>/<slug>] [--version <n>]"],
    args: ["target"],
    options: { ...version, ...server },
    run: async (input, out) => (await import("./review.ts")).deleteCommand(input, out),
  }),
  command({
    name: "undelete",
    usage: "undelete [<project>/<slug>] [--version <n>]",
    help: null,
    args: ["target"],
    options: { ...version, ...server },
    run: async (input, out) => (await import("./review.ts")).undeleteCommand(input, out),
  }),
  command({
    name: "share",
    usage:
      "share [<project>/<slug>] --link [--comment] [--expires 1d|7d|30d] | --invite <email> [--comment|--edit|--publish] | --team <slug> [--comment|--edit]",
    help: [
      "artifacts share [<project>/<slug>] --link [--comment] [--expires 1d|7d|30d]",
      "artifacts share [<project>/<slug>] --invite <email> [--comment|--edit|--publish]",
      "artifacts share [<project>/<slug>] --team <slug> [--comment|--edit]",
    ],
    args: ["target"],
    options: {
      link: { type: "boolean" },
      invite: { type: "string" },
      team: { type: "string" },
      comment: { type: "boolean" },
      edit: { type: "boolean" },
      publish: { type: "boolean" },
      expires: { type: "string" },
      ...server,
    },
    run: async (input, out) => (await import("./people.ts")).shareCommand(input, out),
  }),
  command({
    name: "teams",
    usage: "teams",
    options: server,
    run: async (input, out) => (await import("./people.ts")).teamsCommand(input, out),
  }),
  command({
    name: "project",
    usage: "project access [<project>]",
    args: ["sub", "project"],
    options: server,
    run: async (input, out) => (await import("./people.ts")).projectCommand(input, out),
  }),
];

export const commandNamed = (name: string) => COMMANDS.find((entry) => entry.name === name);

const forms = (entry: Command) => (typeof entry.usage === "string" ? [entry.usage] : entry.usage);

export const commandNames = COMMANDS.map((entry) => entry.name);

/** `Usage: artifacts <form>`, from the table: the form at an index, those of a subcommand, or them all. */
export function usageLines(entry: Command, which?: number | string) {
  const all = forms(entry);
  const some =
    typeof which === "number"
      ? all.slice(which, which + 1)
      : all.filter((form) => form.split(" ")[1] === which);
  return (some.length > 0 ? some : all)
    .map((form, i) => `${i === 0 ? "Usage:" : "      "} artifacts ${form}`)
    .join("\n");
}

export const commandHelp = (entry: Command) =>
  `${usageLines(entry)}\nIt also takes --json${entry.options.server?.type === "string" ? " and --server <url|name>" : ""}.`;

export const helpText = (version: string) =>
  [
    `artifacts ${version}`,
    "",
    ...COMMANDS.flatMap((entry) =>
      entry.help === null ? [] : (entry.help ?? [`artifacts ${forms(entry)[0]}`]).map((line) => `  ${line}`),
    ),
    "",
    "artifacts <command> --help shows one command. Every command takes --json. Commands that talk to a server take --server <url|name>",
    '(on upgrade, --server means "the server too", and it can\'t name one).',
  ].join("\n");
