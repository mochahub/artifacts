import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { init } from "es-module-lexer";
import { crawl, jsRefs } from "../src/bundle/crawl.ts";
import { loadManifest } from "../src/bundle/manifest.ts";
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
  const linked = (links: string, prepare: (dir: string) => void = () => {}) =>
    crawlWith(`<div data-frame="one">${links}</div>`, prepare);

  test("a link to another file of the artifact publishes it, and what that file needs", async () => {
    const { files, problems } = await linked('<a href="../making.html?from=film#cast">Making</a>', (dir) => {
      writeFileSync(join(dir, "making.html"), '<img src="still.png"><a href="boards/main.html">Back</a>');
      writeFileSync(join(dir, "still.png"), "png");
    });
    expect(problems).toEqual([]);
    expect(files.has("making.html")).toBe(true);
    expect(files.has("still.png")).toBe(true);
  });

  test("a link to nothing is a missing file", async () => {
    const { problems } = await linked('<a href="../makng.html">Making</a>');
    expect(problems).toMatchObject([{ rule: "files/missing", file: "boards/main.html" }]);
  });

  test("a link out of the folder is refused", async () => {
    const { problems } = await linked('<a href="../../elsewhere.html">Out</a>');
    expect(problems.map((problem) => problem.rule)).toEqual(["files/outside"]);
  });

  test("other sites, the viewer's own paths, a page's id and jumps are left to the viewer", async () => {
    const { files, problems } = await linked(
      [
        '<a href="https://cloud.example/s/abc">Folder</a>',
        '<a href="/api/artifacts/a1/files/shared/Cut.mp4">Download</a>',
        '<a href="/demo/another">Another artifact</a>',
        '<a href="mailto:owner@example.test">Write</a>',
        '<a href="#credits">Credits</a>',
        '<a href="?speed=2">Faster</a>',
        '<a href="../mocks">By id</a>',
        "<a>No address</a>",
      ].join(""),
    );
    expect(problems).toEqual([]);
    expect([...files.keys()].filter((path) => path.endsWith(".mp4") || path === "mocks")).toEqual([]);
  });
});

describe("the references in a script", () => {
  test("named files count, and an import worked out at run time doesn't", async () => {
    await init;
    const js =
      'import a from "./a.js"; export * from "./b.js"; import("./c.js"); import(`./d/${x}.js`); import(x); import.meta.url;';
    expect(jsRefs(js)).toEqual(["./a.js", "./b.js", "./c.js"]);
  });
});
