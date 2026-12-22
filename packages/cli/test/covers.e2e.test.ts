import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { pages } from "../../../apps/server/src/db/schema.ts";
import { artifactAt, cliJson, hostedServer, sandbox } from "./sandbox.ts";

test("publish captures the desktop first screen and refresh restores the cover without republishing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "artifacts-cli-cover-"));
  const box = sandbox();
  const { t, url, token } = await hostedServer();
  const env = { ...box.env, ARTIFACTS_URL: url, ARTIFACTS_TOKEN: token };
  const target = "cover-test/desktop-preview";
  try {
    mkdirSync(join(dir, "fixtures"));
    writeFileSync(join(dir, "fixtures/data.json"), '{"shared":{"available":true}}');
    writeFileSync(
      join(dir, "artifact.json"),
      JSON.stringify({
        project: "cover-test",
        slug: "desktop-preview",
        title: "Desktop preview",
        summary: "A long page with a different layout on narrow screens.",
        pages: [{ id: "show", kind: "prototype", src: "preview.html", device: "iphone" }],
      }),
    );
    writeFileSync(
      join(dir, "preview.html"),
      `<!doctype html><meta name="viewport" content="width=device-width">
<style>
  * { margin: 0; }
  main { height: 100vh; background: #a60010; }
  @media (min-width: 1200px) { main { background: #1456ad; } }
  footer { height: 700px; background: #ffc000; }
</style><main><h1>Above the fold</h1></main><footer>Below the fold</footer>
<script>
  const fail = () => { document.querySelector("main").style.background = "#a60010"; };
  if (!window.__ARTIFACTS_FIXTURES__?.shared?.available) fail();
  // The page policy: WebAssembly runs (this module returns 42), and eval doesn't.
  try {
    const bytes = Uint8Array.from(atob("AGFzbQEAAAABBQFgAAF/AwIBAAcFAQFhAAAKBgEEAEEqCw=="), (c) => c.charCodeAt(0));
    if (new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports.a() !== 42) fail();
  } catch { fail(); }
  try { new Function("return 1")(); fail(); } catch {}
</script>`,
    );
    expect(await cliJson(["publish"], env, dir)).toMatchObject({ version: 1 });
    const artifact = await artifactAt(t, token, target);
    if (!("renderHash" in artifact.cover)) throw new Error("No cover");
    expect(artifact.cover).toMatchObject({ w: 1280, h: 800 });
    const blob = await t.server.bucket.get(`blobs/${artifact.cover.renderHash}`);
    if (!blob) throw new Error("No cover blob");
    const { data, info } = await sharp(blob.body).raw().toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width: 1280, height: 800 });
    const last = (info.width * info.height - 1) * info.channels;
    expect(data[last + 2]).toBeGreaterThan(150);
    expect(data[last]).toBeLessThan(50);

    // The version has no cover, as if it came from an old CLI. The local source is gone too.
    await t.server.db.update(pages).set({ meta: sql`${pages.meta} - 'cover'` });
    rmSync(join(dir, "preview.html"));
    expect(await cliJson(["cover", "refresh", target], env, dir)).toMatchObject({
      version: 1,
      pages: ["show"],
    });
    const after = await artifactAt(t, token, target);
    expect(after.latestVersion).toBe(1);
    expect(after.cover).toEqual(artifact.cover);
  } finally {
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
    rmSync(box.home, { recursive: true, force: true });
  }
}, 60_000);
