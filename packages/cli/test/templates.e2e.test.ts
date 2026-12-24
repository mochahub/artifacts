import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { TEMPLATES, TYPE_STARTERS } from "@artifacts/kit/templates";
import type { TestServer } from "../../../apps/server/test/helpers.ts";
import { kitFiles } from "../src/kit.ts";
import type { Output } from "../src/output.ts";
import { ensureHelper } from "../src/render/install.ts";
import { cli, cliJson, hostedServer, sandbox, versionOf } from "./sandbox.ts";

const NAMES = Object.keys(TEMPLATES);
const kit = join(import.meta.dir, "../../kit/src/templates");

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

test("the embedded templates are every file in the kit's folders", () => {
  expect([...NAMES, "types"].sort()).toEqual(readdirSync(kit).sort());
  for (const name of NAMES) {
    const onDisk = walk(join(kit, name)).map((path) => relative(join(kit, name), path).replace(/\.txt$/, ""));
    expect(
      Object.keys(TEMPLATES[name] as object)
        .map((p) => p.replace(/\.txt$/, ""))
        .sort(),
    ).toEqual(onDisk.sort());
  }
});

test("the embedded type starters are every file in the kit's type folders", () => {
  const typeRoot = join(kit, "types");
  expect(Object.keys(TYPE_STARTERS).sort()).toEqual(readdirSync(typeRoot).sort());
  for (const [type, files] of Object.entries(TYPE_STARTERS)) {
    const folder = join(typeRoot, type);
    const onDisk = walk(folder).map((path) => relative(folder, path));
    expect(Object.keys(files).sort()).toEqual(onDisk.sort());
    expect(JSON.parse(files["artifact.json"]).type).toBe(type);
  }
});

test("each template's text carries none of the forbidden patterns", () => {
  for (const files of [...Object.values(TEMPLATES), ...Object.values(TYPE_STARTERS)]) {
    for (const [path, body] of Object.entries(files)) {
      expect(`${path}: ${/\sborder-left\s*:|backdrop-filter|linear-gradient\([^)]*#|\s·\s/.test(body)}`).toBe(
        `${path}: false`,
      );
      expect(body.includes("/Users/")).toBe(false);
    }
  }
});

describe("templates", () => {
  let t: TestServer;
  let url: string;
  let token: string;
  const box = sandbox();
  const env = () => ({ ...box.env, ARTIFACTS_URL: url, ARTIFACTS_TOKEN: token });
  const folders = new Map<string, string>();

  beforeAll(async () => {
    ({ t, url, token } = await hostedServer());
  });
  afterAll(() => t.stop());

  for (const name of NAMES) {
    test(`${name} initializes, lints clean, renders and publishes`, async () => {
      const dir = mkdtempSync(join(tmpdir(), `artifacts-template-${name}-`));
      const init = await cli(
        ["init", "--template", name, "--project", "templates", "--slug", name, "--in-repo", "--json"],
        env(),
        dir,
      );
      expect(init.code).toBe(0);
      folders.set(name, dir);
      const lint = await cliJson(["lint"], env(), dir);
      expect(lint.problems).toEqual([]);
      expect(lint.ok).toBe(true);
      const published = await cli(["publish", "--json", "-m", "First"], env(), dir);
      expect(published.stderr).toContain("still the template's");
      expect(published.code).toBe(0);
      expect(JSON.parse(published.stdout).version).toBe(1);
    }, 90_000);
  }

  test("one accent reaches every template, on canvases and in article pages", async () => {
    const accent = "#00a36c";
    let articles = 0;
    for (const name of NAMES) {
      const dir = folders.get(name) as string;
      const path = join(dir, "artifact.json");
      const manifest = JSON.parse(readFileSync(path, "utf8"));
      writeFileSync(path, JSON.stringify({ ...manifest, summary: "Mine.", theme: { accent } }));
      const body = await cliJson(["publish", "-m", "Rebrand"], env(), dir);
      expect(body.version).toBe(2);
      // Pixels, not the stylesheet: every template has at least one frame that really changed.
      expect(body.changes.frames.changed.length).toBeGreaterThan(0);
      const { version } = await versionOf(t, token, `templates/${name}`, 2);
      for (const page of version.pages) {
        if (page.kind !== "article") continue;
        articles += 1;
        expect(`${name}/${page.key}: ${page.theme?.accent}`).toBe(`${name}/${page.key}: ${accent}`);
      }
    }
    // Some templates are articles, so the check above ran.
    expect(articles).toBeGreaterThan(0);
  }, 240_000);
});

/** The viewer's side of the data API, as far as a starter asks: one saved value, and calls that can fail. */
const PARENT = `<!doctype html><iframe sandbox="allow-scripts" style="width:100vw;height:95vh;border:0"></iframe><script>
  window.saved = null;
  window.failing = new URLSearchParams(location.search).get("failing");
  addEventListener("message", ({ data: { id, op }, source }) => {
    const answer = (body) => source.postMessage({ artifacts: 1, id, ...body }, "*");
    if (op.kind === window.failing) return answer({ ok: false, error: { code: "unavailable", message: "Down" } });
    if (op.kind === "whoami") return answer({ ok: true, result: { name: "Ana", kind: "member", canWrite: true } });
    if (op.kind === "put") window.saved = op.value;
    if (op.kind === "get" && !window.saved)
      return answer({ ok: false, error: { code: "not_found", message: "None" } });
    answer({ ok: true, result: { value: window.saved, etag: "1" } });
  });
  document.querySelector("iframe").src = new URLSearchParams(location.search).get("type") + "/index.html";
</script>`;

describe("type starters in WebKit, in the viewer's kind of frame", () => {
  // biome-ignore lint/suspicious/noExplicitAny: playwright-core comes from the helper folder, without its types.
  let browser: any;
  let server: ReturnType<typeof Bun.serve>;
  /** A starter's file, changed for one test. */
  const edited = new Map<string, string>();

  beforeAll(async () => {
    const helper = ensureHelper({ say: console.log } as unknown as Output);
    const { webkit } = await import(join(helper, "node_modules/playwright-core/index.mjs"));
    browser = await webkit.launch();
    server = Bun.serve({
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname.slice(1);
        const [type, ...rest] = path.split("/");
        const name = rest.join("/");
        const files: Record<string, string> = {
          ...TYPE_STARTERS[type as keyof typeof TYPE_STARTERS],
          ...kitFiles(),
        };
        const body = path === "" ? PARENT : (edited.get(path) ?? files[name]);
        const kind = path === "" ? "text/html" : Bun.file(name).type;
        // The frame has no origin of its own, so even its own modules are another site's.
        return new Response(body, {
          status: body === undefined ? 404 : 200,
          headers: { "Content-Type": kind, "Access-Control-Allow-Origin": "*" },
        });
      },
    });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    server?.stop(true);
  });

  async function open(type: string, options: { failing?: string; colorScheme?: "dark" } = {}) {
    const page = await browser.newPage({
      viewport: { width: 393, height: 852 },
      colorScheme: options.colorScheme ?? "light",
    });
    await page.goto(`${server.url}?type=${type}&failing=${options.failing ?? ""}`);
    return { page, frame: page.frameLocator("iframe") };
  }
  const cell = (key: string) => `[data-anchor="cell-${key}"] input`;
  const status = (text: string) => `#status:text-is("${text}")`;

  test("a sheet opens with its first rows, and saving one cell keeps the others", async () => {
    const { page, frame } = await open("sheets");
    await frame.locator(status("Ready to edit")).waitFor();
    expect(await frame.locator(cell("b1")).inputValue()).toBe("Support");
    await frame.locator(cell("b2")).fill("Sales");
    await frame.locator(cell("b2")).press("Enter");
    await frame.locator(status("Saved")).waitFor();
    const saved = await page.evaluate("window.saved.cells");
    expect(saved).toMatchObject({ a1: "1042", b1: "Support", b2: "Sales" });
    await page.close();
  });

  test("a sheet has a row for every starting row, and none is needed", async () => {
    const html = TYPE_STARTERS.sheets["index.html"];
    edited.set("sheets/index.html", html.replace('"a1": "1042"', '"a1": "1042", "b25": "Finance"'));
    const long = await open("sheets");
    await long.frame.locator(status("Ready to edit")).waitFor();
    expect(await long.frame.locator(cell("b25")).inputValue()).toBe("Finance");
    await long.page.close();
    edited.set("sheets/index.html", html.replace(/<script type="application\/json".*?<\/script>/s, ""));
    const blank = await open("sheets");
    await blank.frame.locator(status("Ready to edit")).waitFor();
    expect(await blank.frame.locator("tbody tr").count()).toBe(20);
    await blank.page.close();
    edited.delete("sheets/index.html");
  });

  test("a sheet that didn't load can be tried again", async () => {
    const { page, frame } = await open("sheets", { failing: "get" });
    await frame.locator(status("Couldn’t load the sheet.")).waitFor();
    await page.evaluate("window.failing = null");
    await frame.locator("#retry").click();
    await frame.locator(status("Ready to edit")).waitFor();
    expect(await frame.locator("#retry").isVisible()).toBe(false);
    await page.close();
  });

  test("slides show one at a time whatever their layout, and follow a presentation remote", async () => {
    edited.set("slides/style.css", `${TYPE_STARTERS.slides["style.css"]}\n.slide { display: grid; }`);
    const html = TYPE_STARTERS.slides["index.html"];
    edited.set("slides/index.html", html.replace("<section", '<section class="slide"></section>\n<section'));
    const { page, frame } = await open("slides");
    // The added slide isn't marked hidden, and nobody changed the counter in the HTML.
    await frame.locator('#counter:text-is("1 / 4")').waitFor();
    expect(await frame.locator(".slide:visible").count()).toBe(1);
    await frame.locator("#next").focus();
    for (const [key, at] of [
      ["PageDown", 2],
      ["PageDown", 3],
      ["PageUp", 2],
    ] as const) {
      await page.keyboard.press(key);
      expect(await frame.locator("#counter").textContent()).toBe(`${at} / 4`);
      expect(await frame.locator(".slide:visible").count()).toBe(1);
    }
    await page.close();
  });

  test("a data page still draws when its teams are renamed", async () => {
    const html = TYPE_STARTERS.data["index.html"].replaceAll('"Support"', '"Payments"');
    edited.set("data/index.html", html);
    const { page, frame } = await open("data");
    await frame.locator("#teams rect").first().waitFor();
    expect(await frame.locator("#share").textContent()).toBe("65.2%");
    expect(await frame.locator("#share-label").textContent()).toBe("Share sent to Payments");
    await page.close();
    edited.delete("data/index.html");
  });

  test("a data page shows every bar of five teams, and survives having none", async () => {
    const html = TYPE_STARTERS.data["index.html"];
    const withTeams = (teams: object[]) =>
      html.replace(/"teams": \[.*\]/, `"teams": ${JSON.stringify(teams)}`);
    edited.set("data/index.html", withTeams([5, 4, 3, 2, 1].map((value) => ({ label: `T${value}`, value }))));
    const five = await open("data");
    await five.frame.locator("#teams rect").nth(4).waitFor();
    const [chart, last] = await Promise.all(
      ["#teams", "#teams rect:last-of-type"].map((at) => five.frame.locator(at).boundingBox()),
    );
    expect(last.y + last.height).toBeLessThan(chart.y + chart.height);
    await five.page.close();
    edited.set("data/index.html", withTeams([]));
    const none = await open("data");
    await none.frame.locator("#weekly circle").first().waitFor();
    expect(await none.frame.locator("#share").textContent()).toBe("—");
    await none.page.close();
    edited.delete("data/index.html");
  });

  test("a link on a starter takes the page's text colour in dark mode", async () => {
    for (const type of ["docs", "slides", "sheets", "design", "data"] as const) {
      const html = TYPE_STARTERS[type]["index.html"].replace(
        "</main>",
        '<p><a id="link" href="#x">x</a></p></main>',
      );
      edited.set(`${type}/index.html`, html);
      const { page, frame } = await open(type, { colorScheme: "dark" });
      const color = 'getComputedStyle(document.querySelector("#link")).color';
      const around = 'getComputedStyle(document.querySelector("#link").parentElement).color';
      await frame.locator("#link").waitFor();
      const colors = await page.frames()[1].evaluate(`[${color}, ${around}]`);
      expect(`${type} ${colors[0]}`).toBe(`${type} ${colors[1]}`);
      await page.close();
    }
  });
});
