import type { Connector } from "@artifacts/schema";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { overflowsSideways } from "./helpers.ts";

test.use({ serviceWorkers: "block" });

const AGENTS = [
  ["Claude Code", "claude mcp add --transport http --scope user artifacts", "claude-code"],
  ["Codex CLI", "codex mcp login artifacts", "codex-cli"],
  ["Cursor", '"mcpServers"', null],
  ["Gemini CLI", '"httpUrl"', null],
  ["GitHub Copilot in VS Code", '"type": "http"', null],
  ["Windsurf", '"serverUrl"', null],
  ["OpenCode", '"type": "remote"', null],
  ["Claude.ai and ChatGPT", "/api/mcp", "remote"],
] as const;

const MACHINE: Connector = {
  id: "connector-1",
  environmentId: "environment-1",
  label: "Studio laptop",
  platform: "macOS",
  version: "1.0.0",
  serverOrigin: "https://artifacts.example.test",
  projects: [{ id: "project-1", name: "Artifacts" }],
  online: true,
  lastSeenAt: "2026-01-01T00:00:00Z",
};

const showMachine = (page: Page) =>
  page.route("**/api/connectors", (route) => route.fulfill({ json: [MACHINE] }));

// Ignore intrinsically short inline text on a single line, such as /mcp. A narrow block or
// a wrapped inline element is a layout failure, even when its side of the row is clipped.
async function expectReadableText(root: Locator) {
  const narrow = await root.locator("*").evaluateAll((elements) =>
    elements.flatMap((el) => {
      const ownText = Array.from(el.childNodes)
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent?.trim())
        .filter(Boolean)
        .join(" ");
      if (!ownText) return [];
      const { width, height } = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (height === 0 || style.visibility !== "visible") return [];
      if (style.display === "inline" && el.getClientRects().length === 1) return [];
      return width < 40 ? [{ text: ownText, width }] : [];
    }),
  );
  expect(narrow).toEqual([]);
}

// Test the exact clipboard payload without relying on Safari clipboard permission prompts.
test.beforeEach(async ({ page }, info) => {
  const iphone = info.project.name === "iphone";
  await page.setViewportSize(iphone ? { width: 393, height: 852 } : { width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      value: async (text: string) => {
        document.documentElement.dataset.copied = text;
      },
    });
  });
});

test("the connector diagram shows online and offline machines and their details", async ({ page }) => {
  await page.route("**/api/connectors", (route) =>
    route.fulfill({
      json: [
        MACHINE,
        { ...MACHINE, id: "connector-2", label: "Workshop PC", platform: "linux", online: false },
      ],
    }),
  );
  await page.goto("/settings/agents");
  const main = page.getByRole("main");
  const diagram = main.getByRole("region", { name: "T3 machines" });
  await expect(diagram.getByText("Artifacts server", { exact: true })).toBeVisible();
  await expect(diagram.getByText("Online, macOS, 1 project", { exact: true })).toBeVisible();
  await expect(diagram.getByText("Offline, Linux, 1 project", { exact: true })).toBeVisible();
  const laptop = diagram.getByRole("listitem").filter({ hasText: MACHINE.label });
  await laptop.getByText(MACHINE.label, { exact: true }).click();
  await expect(laptop.getByText(MACHINE.serverOrigin ?? "", { exact: true })).toBeVisible();
  await expect(laptop.getByText(MACHINE.environmentId, { exact: true })).toBeVisible();
  await expect(laptop.getByRole("button", { name: `Revoke ${MACHINE.label}` })).toBeVisible();
  await expectReadableText(main);
  expect(await overflowsSideways(page)).toBe(false);
});

test("Agents shows copyable setup instructions for every agent", async ({ page, baseURL }, info) => {
  await showMachine(page);
  await page.goto("/settings/agents");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Connect an agent" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "T3 machines" })).toBeVisible();
  await expect(main.getByText(MACHINE.label)).toBeVisible();

  const list = main.getByRole("tablist", { name: "Agents" });
  const panel = main.getByRole("tabpanel");
  const url = `${baseURL}/api/mcp`;
  await expect(list.getByRole("tab")).toHaveCount(AGENTS.length);
  const scrolls = await list.evaluate((element) => element.scrollWidth > element.clientWidth);
  if (info.project.name === "iphone") expect(scrolls).toBe(true);
  const rows = await list
    .getByRole("tab")
    .evaluateAll((tabs) => new Set(tabs.map((tab) => tab.getBoundingClientRect().top)).size);
  expect(rows).toBe(1);

  for (const [name, format, screenshot] of AGENTS) {
    const tab = list.getByRole("tab", { name, exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(panel).toHaveAccessibleName(name);
    const remote = name === "Claude.ai and ChatGPT";
    const copy = panel.getByRole("button", { name: remote ? "Copy server URL" : "Copy MCP configuration" });
    const snippet = panel
      .getByRole("row", { name: remote ? /Copy the server URL/ : /Connect MCP/ })
      .locator("pre");
    await expect(snippet).toContainText(format);
    await expect(snippet).toContainText(url);
    if (name === "OpenCode") {
      expect(JSON.parse((await snippet.textContent()) ?? "")).toMatchObject({
        mcp: { servers: { artifacts: { type: "remote", url } } },
      });
    }
    await expect(copy).toBeVisible();
    if (!remote) {
      await expect(panel.getByRole("row", { name: /Install the CLI/ })).toContainText(
        "releases/latest/download/install.sh",
      );
      await expect(panel.getByRole("row", { name: /Add the skill/ })).toBeVisible();
      await expect(panel.getByRole("button", { name: "Copy CLI sign-in command" })).toBeVisible();
    }
    await expectReadableText(main);
    expect(await overflowsSideways(page)).toBe(false);
    if (screenshot) {
      const device = info.project.name === "iphone" ? "iphone" : "desktop";
      await page.screenshot({
        path: `../../docs/mocks/shots/22-agents-${device}-${screenshot}.png`,
        scale: "css",
        fullPage: true,
      });
    }
    await copy.click();
    await expect(panel.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-copied", (await snippet.textContent()) ?? "");
  }

  await list.getByRole("tab", { name: "Claude.ai and ChatGPT" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(list.getByRole("tab", { name: "Claude Code" })).toBeFocused();
  await expect(panel).toHaveAccessibleName("Claude Code");
});

test("Home opens the guide and keeps the prompt ready to copy", async ({ page }, info) => {
  const iphone = info.project.name === "iphone";
  if (!iphone) await showMachine(page);
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "New item" });
  await page.getByRole("button", { name: "New item", exact: true }).click();
  if (iphone) {
    await dialog.getByRole("button", { name: "Any other agent" }).click();
    await expect(dialog.getByRole("heading", { name: "Connect an agent" })).toBeVisible();
    await dialog.getByRole("button", { name: "Back to new item" }).click();
  }
  await dialog.getByRole("button", { name: "Docs", exact: true }).click();

  const prompt = dialog.getByRole("textbox", { name: "Prompt" });
  await prompt.fill("Write a short release note.");
  if (iphone) {
    await dialog.getByRole("button", { name: "Any other agent" }).click();
  } else {
    await expect(dialog.getByRole("button", { name: "Start in T3" })).toBeEnabled();
    await dialog.getByLabel("Made by").selectOption({ label: "Any other agent" });
  }
  await expect(dialog.getByRole("heading", { name: "Connect an agent" })).toBeVisible();
  const tab = dialog.getByRole("tab", { name: "Windsurf" });
  await tab.click();
  await expect(dialog.getByRole("tabpanel")).toContainText('"serverUrl"');
  await expectReadableText(dialog);
  expect(await overflowsSideways(page)).toBe(false);
  await dialog.getByRole("button", { name: "Back to new item" }).click();
  await expect(prompt).toHaveValue("Write a short release note.");
  await dialog.getByRole("button", { name: "Copy prompt for your agent" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Prompt copied.");
  await expect(page.locator("html")).toHaveAttribute("data-copied", /Write a short release note\./);
});
