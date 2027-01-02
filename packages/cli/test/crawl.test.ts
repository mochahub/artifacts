import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { init } from "es-module-lexer";
import { crawl, jsRefs } from "../src/bundle/crawl.ts";
import { typeOf } from "../src/bundle/layout.ts";
import { loadManifest } from "../src/bundle/manifest.ts";
import { staticLint } from "../src/lint/static.ts";
import { copyFixture, fixture } from "./sandbox.ts";

async function crawlWith(board: string, prepare: (dir: string) => void = () => {}) {
  const dir = copyFixture(fixture("small"));
  writeFileSync(join(dir, "boards/main.html"), board);
  prepare(dir);
  const { manifest } = loadManifest(dir);
  return crawl(dir, manifest as NonNullable<typeof manifest>);
}

describe("what a bundle may reach", () => {
  test("a link to a file outside the folder isn't followed, so it can't be published", async () => {
    const secrets = mkdtempSync(join(tmpdir(), "artifacts-secrets-"));
    writeFileSync(join(secrets, "id_rsa"), "PRIVATE KEY");
    const { files, problems } = await crawlWith(
      '<div data-frame="one"><img src="../photo.png"></div>',
      (dir) => symlinkSync(join(secrets, "id_rsa"), join(dir, "photo.png")),
    );
    expect(files.has("photo.png")).toBe(false);
    expect(problems.map((problem) => problem.rule)).toContain("files/outside");
  });

  test("a link to a file inside the folder is fine", async () => {
    const { files, problems } = await crawlWith(
      '<div data-frame="one"><img src="../alias.png"></div>',
      (dir) => {
        mkdirSync(join(dir, "assets"));
        writeFileSync(join(dir, "assets/real.png"), "png");
        symlinkSync(join(dir, "assets/real.png"), join(dir, "alias.png"));
      },
    );
    expect(files.has("alias.png")).toBe(true);
    expect(problems).toEqual([]);
  });

  test("a stray % in a reference is a missing file, not a crash", async () => {
    const { problems } = await crawlWith('<div data-frame="one"><img src="../100%.png"></div>');
    expect(problems.map((problem) => problem.rule)).toEqual(["files/missing"]);
  });
});

describe("the links on a page", () => {
  /** A free-form film page beside the fixture's board, which gets the same links. */
  async function linked(links: string, prepare: (dir: string) => void = () => {}) {
    const dir = copyFixture(fixture("small"));
    const manifest = JSON.parse(readFileSync(join(dir, "artifact.json"), "utf8"));
    manifest.pages.push({ id: "film", kind: "prototype", src: "film.html", device: "none" });
    writeFileSync(join(dir, "artifact.json"), JSON.stringify(manifest));
    writeFileSync(join(dir, "film.html"), `<h1>Film</h1>${links}`);
    prepare(dir);
    const loaded = loadManifest(dir);
    return crawl(dir, loaded.manifest as NonNullable<typeof loaded.manifest>);
  }

  test("a link to another file of the artifact publishes it, what it needs, and what it links to", async () => {
    const { files, problems } = await linked('<a href="making.html?from=film#cast">Making</a>', (dir) => {
      writeFileSync(
        join(dir, "making.html"),
        '<img src="still.png"><a href="film.html">Back</a><a href="notes/more.html">More</a>',
      );
      writeFileSync(join(dir, "still.png"), "png");
      mkdirSync(join(dir, "notes"));
      writeFileSync(join(dir, "notes/more.html"), '<a href="../making.html">Up</a>');
    });
    expect(problems).toEqual([]);
    for (const path of ["film.html", "making.html", "still.png", "notes/more.html"]) {
      expect(files.has(path)).toBe(true);
    }
  });

  test("a link to nothing, or out of the folder, is a warning and publishes nothing", async () => {
    const { files, problems } = await linked(
      '<a href="makng.html">Making</a><a href="../../elsewhere.html">Out</a>',
    );
    expect(problems).toMatchObject([
      { rule: "links/missing", severity: "warning", file: "film.html" },
      { rule: "links/missing", severity: "warning", file: "film.html" },
    ]);
    expect([...files.keys()].some((path) => path.includes("elsewhere"))).toBe(false);
  });

  test("other sites, the viewer's own paths, the backend, a page's id and jumps are not files", async () => {
    const { files, problems } = await linked(
      [
        '<a href="https://cloud.example/s/abc">Folder</a>',
        '<a href="/api/artifacts/a1/files/shared/Cut.mp4">Download</a>',
        '<a href="/demo/another">Another artifact</a>',
        '<a href="mailto:owner@example.test">Write</a>',
        '<a href="#credits">Credits</a>',
        '<a href="?speed=2">Faster</a>',
        '<a href="api/export">Export</a>',
        '<a href="mocks">By id</a>',
        "<a>No address</a>",
      ].join(""),
    );
    expect(problems).toEqual([]);
    expect([...files.keys()].filter((path) => /mp4|mocks$|export/.test(path))).toEqual([]);
  });

  test("a board's links are a picture of a product: never followed, never a problem", async () => {
    const { files, problems } = await crawlWith(
      '<div data-frame="one"><a href="pricing.html">Pricing</a><a href="../secret.html">Other</a></div>',
      (dir) => writeFileSync(join(dir, "secret.html"), "not linked from a page"),
    );
    expect(problems).toEqual([]);
    expect(files.has("secret.html")).toBe(false);
  });
});

test("the guide's Rive recipe, word for word, publishes the player and the animation", async () => {
  const guide = readFileSync(join(import.meta.dir, "../../../skill/references/micro-apps.md"), "utf8");
  const recipe = /\*\*Rive:\*\*[\s\S]*?```html\n([\s\S]*?)```/.exec(guide)?.[1] as string;
  const shipped = ["boards/vendor/rive/rive.js", "boards/vendor/rive/rive.wasm", "boards/media/hero.riv"];
  const { files, problems } = await crawlWith(recipe, (dir) => {
    mkdirSync(join(dir, "boards/vendor/rive"), { recursive: true });
    mkdirSync(join(dir, "boards/media"));
    for (const path of shipped) writeFileSync(join(dir, path), "");
  });
  expect(problems).toEqual([]);
  expect([...files.keys()]).toEqual(expect.arrayContaining(shipped));
  // Browsers compile WebAssembly while it downloads only when it has this type.
  expect(typeOf("vendor/rive/rive.wasm")).toBe("application/wasm");
});

describe("the references in a script", () => {
  test("named files count, and an import worked out at run time doesn't", async () => {
    await init;
    const js =
      'import a from "./a.js"; export * from "./b.js"; import("./c.js"); import(`./d/${x}.js`); import(x); import.meta.url;';
    expect(jsRefs(js)).toEqual(["./a.js", "./b.js", "./c.js"]);
  });
});

describe("trusted origins in lint and crawl", () => {
  function prototypeDir(html: string, extra: Record<string, string> = {}) {
    const dir = copyFixture(fixture("small"));
    writeFileSync(
      join(dir, "artifact.json"),
      JSON.stringify({
        project: "demo",
        slug: "gallery",
        title: "Gallery",
        summary: "Private media test.",
        pages: [{ id: "main", kind: "prototype", src: "index.html", device: "none" }],
      }),
    );
    writeFileSync(join(dir, "index.html"), html);
    for (const [path, body] of Object.entries(extra)) writeFileSync(join(dir, path), body);
    const { manifest } = loadManifest(dir);
    return { dir, manifest: manifest as NonNullable<typeof manifest> };
  }

  test("allows prototype images, media, background images and fetch() to trusted origins", async () => {
    const trusted = new Set(["https://media.example.test"]);
    const { dir, manifest } = prototypeDir(
      [
        "<!doctype html><style>.hero{background-image:url('https://media.example.test/bg.jpg')}</style>",
        '<img src="https://media.example.test/photo.jpg">',
        '<video src="https://media.example.test/clip.mp4" poster="https://media.example.test/poster.jpg"></video>',
        '<audio src="https://media.example.test/sound.mp3"></audio>',
        '<script type="module" src="app.js"></script>',
      ].join(""),
      {
        "app.js":
          'const id = 1; fetch("https://media.example.test/api/items"); fetch(`https://media.example.test/items/${id}`);',
      },
    );
    const allowed = await staticLint(dir, manifest, trusted);
    expect(allowed.problems).toEqual([]);

    // Without the allowlist, the exact same files fail closed.
    const blocked = await staticLint(dir, manifest);
    expect(blocked.problems.map((p) => p.rule)).toContain("files/absolute");
    expect(blocked.problems.map((p) => p.rule)).toContain("data/api");
  });

  test("still blocks scripts, stylesheets, iframes, JS imports, unlocked templates and canvas boards even for trusted origins", async () => {
    const trusted = new Set(["https://media.example.test"]);
    for (const html of [
      '<script src="https://media.example.test/app.js"></script>',
      '<link rel="stylesheet" href="https://media.example.test/style.css">',
      '<iframe src="https://media.example.test/embed.html"></iframe>',
      '<style>@font-face{font-family:X;src:url("https://media.example.test/f.woff2")}</style>',
      '<script type="module" src="app.js"></script>',
    ]) {
      const { dir, manifest } = prototypeDir(
        html,
        html.includes("app.js") ? { "app.js": 'import "https://media.example.test/mod.js";' } : {},
      );
      const { problems } = await staticLint(dir, manifest, trusted);
      expect(problems.map((p) => p.rule)).toContain("files/absolute");
    }

    // Template literal that doesn't lock the host with `/` before `${...}` stays blocked.
    const unlocked = prototypeDir('<script type="module" src="app.js"></script>', {
      "app.js": "const x = '.evil.test'; fetch(`https://media.example.test${x}`);",
    });
    expect(
      (await staticLint(unlocked.dir, unlocked.manifest, trusted)).problems.map((p) => p.rule),
    ).toContain("data/api");

    // Canvas boards render offline in WebKit, so external images remain blocked there.
    const canvasDir = copyFixture(fixture("small"));
    writeFileSync(
      join(canvasDir, "boards/main.html"),
      '<div data-frame="one"><img src="https://media.example.test/photo.jpg"></div>',
    );
    const { manifest } = loadManifest(canvasDir);
    expect(
      (await staticLint(canvasDir, manifest as NonNullable<typeof manifest>, trusted)).problems.map(
        (p) => p.rule,
      ),
    ).toContain("files/absolute");
  });
});
