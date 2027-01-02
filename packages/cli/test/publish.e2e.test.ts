import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contentFor, OWNER, signIn, type TestServer } from "../../../apps/server/test/helpers.ts";
import { artifactAt, cli, cliJson, copyFixture, fixture, hostedServer, sandbox } from "./sandbox.ts";

const lint = async (name: string, env: Record<string, string>) => {
  const result = await cli(["lint", "--json"], env, fixture(name));
  return { code: result.code, ...JSON.parse(result.stdout) } as {
    code: number;
    ok: boolean;
    problems: { rule: string; severity: string; message: string }[];
  };
};

test("only outermost elements are frames, so a component's own data-frame is left alone", async () => {
  const { env } = sandbox();
  const result = await cli(["render", "--json"], env, fixture("nested"));
  expect(result.code).toBe(0);
  const { frames } = JSON.parse(result.stdout) as { frames: number };
  expect(frames).toBe(1);
}, 60_000);

describe("lint catches seeded problems", () => {
  const { env } = sandbox();
  const cases = [
    ["overlap", "frames/overlap"],
    ["clipped", "frames/clipped"],
    ["random", "frames/deterministic"],
    ["home", "frames/home-indicator"],
    ["offscreen", "frames/offscreen"],
  ] as const;

  for (const [name, rule] of cases) {
    test(name, async () => {
      const result = await lint(name, env);
      expect(result.code).toBe(1);
      expect(result.problems.map((problem) => problem.rule)).toContain(rule);
    }, 60_000);
  }

  test("low contrast is a warning, not a failure", async () => {
    const result = await lint("contrast", env);
    expect(result.code).toBe(0);
    expect(result.problems).toContainEqual(
      expect.objectContaining({ rule: "contrast/text", severity: "warning" }),
    );
  }, 60_000);

  test("data rules: storage outside the kit, and fixtures for data", async () => {
    const dir = copyFixture(fixture("small"));
    writeFileSync(
      join(dir, "boards/main.html"),
      `${readFileSync(join(dir, "boards/main.html"), "utf8")}<script>localStorage.setItem("a","1");fetch("https://x.test/y")</script>`,
    );
    const bad = await cli(["lint", "--json"], env, dir);
    const rules = JSON.parse(bad.stdout).problems.map((problem: { rule: string }) => problem.rule);
    expect(rules.filter((rule: string) => rule === "data/api")).toHaveLength(2);
    expect(bad.code).toBe(1);
  }, 60_000);

  test("files and ids", async () => {
    const result = await lint("refs", env);
    const rules = result.problems.map((problem) => problem.rule);
    for (const rule of ["files/missing", "files/absolute", "files/outside", "frames/ids"]) {
      expect(rules).toContain(rule);
    }
    expect(result.code).toBe(1);
  }, 60_000);

  test("render with no frames names no contact sheet, and leaves no old one", async () => {
    const dir = copyFixture(fixture("small"));
    const sheet = join(dir, ".artifacts/contact-sheet.png");
    expect((await cli(["render"], env, dir)).code).toBe(0);
    expect(existsSync(sheet)).toBe(true);

    writeFileSync(join(dir, "plan.md"), "# Plan\n\nText.\n");
    writeFileSync(join(dir, "app.html"), "<!doctype html><p>Live</p>");
    writeFileSync(
      join(dir, "artifact.json"),
      JSON.stringify({
        project: "probe",
        slug: "no-frames",
        title: "No frames",
        summary: "An article and a prototype.",
        pages: [
          { id: "plan", kind: "article", src: "plan.md" },
          { id: "app", kind: "prototype", src: "app.html" },
        ],
      }),
    );
    const json = await cli(["render", "--json"], env, dir);
    expect(JSON.parse(json.stdout)).toMatchObject({ frames: 0, contactSheet: null });
    expect(existsSync(sheet)).toBe(false);
    expect((await cli(["render"], env, dir)).stdout).not.toContain("Look at it");
  }, 60_000);

  test("a broken manifest reports its path", async () => {
    const dir = copyFixture(fixture("small"));
    writeFileSync(join(dir, "artifact.json"), '{ "project": "API", "slug": "x", "pages": [] }');
    const result = await cli(["lint", "--json"], env, dir);
    const body = JSON.parse(result.stdout);
    expect(body.problems[0].rule).toBe("manifest/schema");
    expect(result.code).toBe(1);
  });
});

describe("publishing with the real CLI", () => {
  let t: TestServer;
  let url: string;
  const box = sandbox();
  const signedIn = () => ({ ...box.env, ARTIFACTS_URL: url, ARTIFACTS_TOKEN: token });
  let token: string;

  beforeAll(async () => {
    ({ t, url, token } = await hostedServer());
  });
  afterAll(() => t.stop());

  test("publish, republish uploads nothing, and a CSS change reports the right frames", async () => {
    const dir = copyFixture(fixture("small"));
    const publish = async (...args: string[]) => {
      const result = await cli(["publish", "--json", "-m", "go", ...args], signedIn(), dir);
      expect(result.stderr).not.toContain("✗");
      expect(result.code).toBe(0);
      return JSON.parse(result.stdout);
    };

    const first = await publish("--note", "one=Hello");
    expect(first.version).toBe(1);
    expect(first.changes.frames.added.sort()).toEqual(["one", "two"]);

    // A second render gives the same bytes, so nothing goes up. (That the server reuses what it has
    // is api/publish.test.ts's; this is the CLI's renders staying the same.)
    const second = await publish();
    expect(second.version).toBe(2);
    expect(second.uploaded.files).toBe(0);
    expect(second.changes.frames.changed).toEqual([]);
    expect(second.changes.blocks.changed).toEqual([]);

    // A change in shared CSS that only touches one frame's pixels.
    const css = join(dir, "style.css");
    writeFileSync(css, `${readFileSync(css, "utf8")}\n.b { color: #c00; }\n`);
    const third = await publish();
    expect(third.version).toBe(3);
    expect(third.changes.frames.changed).toEqual(["two"]);

    const edited = join(dir, "README.md");
    writeFileSync(edited, readFileSync(edited, "utf8").replace("Second paragraph", "Changed paragraph"));
    const fourth = await publish();
    expect(fourth.changes.frames.changed).toEqual([]);
    expect(fourth.changes.blocks.changed).toEqual(["plan/next/p1"]);
  }, 120_000);

  test("a backend publishes, runs, keeps logs, and its data exports with names", async () => {
    const dir = copyFixture(join(import.meta.dir, "../../../fixtures/micro-app-poll-backend"));
    const published = await cli(["publish", "--json"], signedIn(), dir);
    expect(published.stderr).not.toContain("✗");
    expect(published.code).toBe(0);
    const { id } = await artifactAt(t, token, "demo/poll-backend");

    // The backend answers through the content host, as the person who voted.
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    const content = await contentFor(t, id, { cookie });
    const response = await content.fetch("api/votes", {
      method: "POST",
      headers: { "Sec-Fetch-Dest": "empty", "Content-Type": "application/json" },
      body: '{"choice":"a"}',
    });
    expect(await response.json()).toMatchObject({ totals: { a: 1, b: 0 }, mine: "a", name: "Zahin" });

    const json = (...args: string[]) => cliJson(args, signedIn(), dir);
    expect((await json("logs"))[0].message).toBe("vote from Zahin");
    const exported = JSON.parse((await cli(["data", "export"], signedIn(), dir)).stdout);
    expect(Object.keys(exported.shared.votes.by)).toHaveLength(1);
    expect((await json("data", "ls"))[0].key).toBe("votes");
    expect((await json("data", "get", "votes")).schema).toBe(1);
    await json("data", "clear");
    expect(await json("data", "ls")).toEqual([]);
  }, 120_000);

  test("backend lint: network calls and anything unbundled are refused", async () => {
    const dir = copyFixture(join(import.meta.dir, "../../../fixtures/micro-app-poll-backend"));
    writeFileSync(
      join(dir, "api/index.js"),
      'export default { async fetch() { await fetch("https://x.test"); setTimeout(() => {}, 1); return new Response(""); } };',
    );
    const result = await cli(["lint", "--json"], box.env, dir);
    const body = JSON.parse(result.stdout);
    expect(
      body.problems.filter((p: { rule: string }) => p.rule === "backend/network").length,
    ).toBeGreaterThanOrEqual(2);
    expect(result.code).toBe(1);
  }, 60_000);

  test("init makes something that renders", async () => {
    const dir = copyFixture(fixture("refs"));
    for (const file of ["artifact.json", "board.html"]) Bun.spawnSync(["rm", join(dir, file)]);
    expect(
      (await cli(["init", "--in-repo", "--project", "demo", "--slug", "fresh"], box.env, dir)).code,
    ).toBe(0);
    expect((await cli(["init", "--in-repo"], box.env, dir)).code).toBe(1);
    // It asks for a summary, and nothing else.
    const result = await cli(["lint", "--json"], box.env, dir);
    expect(JSON.parse(result.stdout).problems.map((p: { rule: string }) => p.rule)).toEqual([
      "manifest/summary",
    ]);
    expect((await cli(["render", "--json"], box.env, dir)).code).toBe(0);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain(".artifacts/");
    expect(existsSync(join(dir, "vendor/artifacts-kit/frames.js"))).toBe(true);
  }, 60_000);

  test("a lint error stops a publish", async () => {
    const dir = copyFixture(fixture("overlap"));
    const result = await cli(["publish"], signedIn(), dir);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("nothing was published");
  }, 60_000);

  test("a prototype using an org-trusted origin publishes once trusted, and its content CSP allows it", async () => {
    const dir = copyFixture(fixture("small"));
    writeFileSync(
      join(dir, "artifact.json"),
      JSON.stringify({
        project: "demo",
        slug: "private-gallery",
        title: "Private gallery",
        summary: "Gallery reading from a trusted origin.",
        pages: [{ id: "gallery", kind: "prototype", src: "index.html", device: "none" }],
      }),
    );
    writeFileSync(
      join(dir, "index.html"),
      '<!doctype html><html><body><img src="https://media.example.test/1.jpg"><script>fetch("https://media.example.test/api/items").catch(() => {});</script></body></html>',
    );

    const before = await cli(["publish"], signedIn(), dir);
    expect(before.code).toBe(1);
    expect(before.stderr).toContain("nothing was published");

    const trusted = await cli(
      ["org", "trusted-origins", "add", "https://media.example.test", "--json"],
      signedIn(),
      dir,
    );
    expect(trusted.code).toBe(0);

    const published = await cli(["publish", "--json"], signedIn(), dir);
    expect(published.code).toBe(0);
    const { id } = await artifactAt(t, token, "demo/private-gallery");
    const cookie = await signIn(t, OWNER.email, OWNER.password);
    const content = await contentFor(t, id, { cookie });
    const page = await content.fetch("index.html");
    expect(page.status).toBe(200);
    const csp = page.headers.get("content-security-policy") as string;
    expect(csp).toContain("connect-src http://content.test https://media.example.test;");
    expect(csp).not.toContain(
      "script-src http://content.test 'unsafe-inline' 'wasm-unsafe-eval' https://media.example.test",
    );

    expect(
      (
        await cli(
          ["org", "trusted-origins", "remove", "https://media.example.test", "--json"],
          signedIn(),
          dir,
        )
      ).code,
    ).toBe(0);
  }, 60_000);
});
