import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { MANIFEST } from "@artifacts/schema";
import { Hono } from "hono";
import type { Deps } from "../src/deps.ts";
import { accepted } from "../src/http/compress.ts";
import { serveViewer } from "../src/http/viewer.ts";
import { claim, OWNER, signIn, startTestServer, type TestServer, viewerFixture } from "./helpers.ts";
import { file, published } from "./publish-helper.ts";

test("a coding is used only when the client takes it", () => {
  const pick = (header?: string) => accepted(header, ["br", "gzip"]);
  expect(pick()).toBeNull();
  expect(pick("identity")).toBeNull();
  expect(pick("gzip, deflate, br;q=0.5")).toBe("br");
  expect(pick("GZIP")).toBe("gzip");
  expect(pick("br;q=0, gzip;q=1.0")).toBe("gzip");
  expect(pick("br; q=0.0, gzip;q=0")).toBeNull();
});

describe("the viewer's files", () => {
  const dir = viewerFixture();
  const script = `/* ${"a script that says the same thing again. ".repeat(100)} */`;
  writeFileSync(join(dir, "assets/big-abc.js"), script);
  writeFileSync(join(dir, "assets/big-abc.css"), script);
  writeFileSync(join(dir, "assets/photo-abc.webp"), "x".repeat(5000));
  writeFileSync(join(dir, "sw.js"), script);
  const app = new Hono().get("*", serveViewer(dir, {} as Deps));
  const get = (path: string, encoding = "gzip, br", more: Record<string, string> = {}) =>
    app.request(path, { headers: { "Accept-Encoding": encoding, ...more } });

  test("hashed scripts and styles come compressed, with their type and for good", async () => {
    const script1 = await get("/assets/big-abc.js");
    expect(script1.headers.get("content-encoding")).toBe("br");
    expect(script1.headers.get("vary")).toBe("Accept-Encoding");
    expect(script1.headers.get("content-type")).toStartWith("text/javascript");
    expect(script1.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const bytes = new Uint8Array(await script1.arrayBuffer());
    expect(bytes.length).toBeLessThan(script.length / 4);
    expect(brotliDecompressSync(bytes).toString()).toBe(script);

    const style = await get("/assets/big-abc.css", "gzip");
    expect(style.headers.get("content-encoding")).toBe("gzip");
    expect(style.headers.get("content-type")).toStartWith("text/css");
    expect(gunzipSync(new Uint8Array(await style.arrayBuffer())).toString()).toBe(script);
  });

  test("each is compressed once, however many ask", async () => {
    // Changed on disk, which a hashed file never is: what was kept is what comes back.
    const own = mkdtempSync(join(tmpdir(), "assets-"));
    writeFileSync(join(own, "index.html"), "");
    const path = join(own, "assets");
    await Bun.write(join(path, "once-abc.js"), script);
    const once = new Hono().get("*", serveViewer(own, {} as Deps));
    const read = async () => {
      const response = await once.request("/assets/once-abc.js", { headers: { "Accept-Encoding": "gzip" } });
      return gunzipSync(new Uint8Array(await response.arrayBuffer())).toString();
    };
    expect(await Promise.all([read(), read()])).toEqual([script, script]);
    await Bun.write(join(path, "once-abc.js"), script.replaceAll("same", "next"));
    expect(await read()).toBe(script);
  });

  test("everything else is sent as it is", async () => {
    const plain = async (response: Response | Promise<Response>) =>
      expect((await response).headers.get("content-encoding")).toBeNull();
    const identity = await get("/assets/big-abc.js", "identity");
    expect(identity.headers.get("vary")).toBe("Accept-Encoding");
    expect(await identity.text()).toBe(script);
    await plain(identity);
    await plain(get("/assets/big-abc.js", "br", { Range: "bytes=0-9" }));
    await plain(get("/assets/index-abc.js"));
    await plain(get("/assets/photo-abc.webp"));
    await plain(get("/sw.js"));
  });
});

describe("the API's answers", () => {
  let t: TestServer;
  let token: string;
  let cookie: string;
  let id: string;
  let picture: string;
  /** As it comes off the wire: Bun decodes by itself unless told not to. */
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${t.server.ports.viewer}${path}`, {
      headers: { Host: "viewer.test", Cookie: cookie, "Accept-Encoding": "gzip, br", ...headers },
      redirect: "manual",
      decompress: false,
    });
  const encoding = async (path: string, headers?: Record<string, string>) => {
    const response = await get(path, headers);
    expect(response.status).toBeLessThan(400);
    await response.body?.cancel();
    return response.headers.get("content-encoding");
  };

  beforeAll(async () => {
    t = await startTestServer();
    ({ token } = await claim(t));
    cookie = await signIn(t, OWNER.email, OWNER.password);
    const manifest = file(MANIFEST, JSON.stringify({ title: "Long" }), "application/json");
    for (let i = 0; i < 4; i++) {
      const summary = `The same long words about page ${i}. `.repeat(5);
      ({ id, renderHash: picture } = await published(t, token, {
        slug: `page-${i}`,
        summary,
        extra: [manifest],
      }));
    }
    for (let i = 0; i < 8; i++) {
      const thread = {
        pageKey: "mocks",
        anchor: null,
        body: `Words anyone chose ${i}. `.repeat(20),
        version: 1,
      };
      await t.api(`/api/artifacts/${id}/threads`, { method: "POST", bearer: token, json: thread });
    }
  });
  afterAll(() => t.stop());

  test("a list comes compressed, reads the same, and still answers 304", async () => {
    for (const path of ["/api/home", "/api/projects/camerabuddy/artifacts"]) {
      const plain = await get(path, { "Accept-Encoding": "identity" });
      expect(plain.headers.get("content-encoding")).toBeNull();
      expect(plain.headers.get("vary")).toBe("Accept-Encoding");
      const text = await plain.text();

      const packed = await get(path);
      expect(packed.headers.get("content-encoding")).toBe("gzip");
      expect(packed.headers.get("vary")).toBe("Accept-Encoding");
      expect(packed.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(packed.headers.get("cache-control")).toBe("private, no-cache");
      const bytes = new Uint8Array(await packed.arrayBuffer());
      expect(bytes.length).toBeLessThan(text.length / 2);
      expect(gunzipSync(bytes).toString()).toBe(text);

      // The same answer in other bytes: one tag, weak on the compressed ones.
      const etag = plain.headers.get("etag") as string;
      expect(packed.headers.get("etag")).toBe(`W/${etag}`);
      for (const tag of [etag, `W/${etag}`]) {
        const again = await get(path, { "If-None-Match": tag });
        expect(again.status).toBe(304);
        expect(again.headers.get("content-encoding")).toBeNull();
      }
    }
  });

  test("an answer that can hold a signed address or a token never is", async () => {
    const bodies = [
      `/api/artifacts/${id}/threads`,
      `/api/artifacts/${id}/status`,
      `/api/library/projects/camerabuddy/page-3/bundle`,
    ];
    for (const path of bodies) {
      const response = await get(path);
      expect(response.headers.get("content-encoding")).toBeNull();
      expect((await response.text()).length).toBeGreaterThan(1024);
    }
    // The whole list, so that adding a route means looking at what it answers with.
    const compressed = t.server.routes
      .filter(({ guard }) => "compress" in guard && guard.compress)
      .map(({ method, path }) => `${method} ${path}`);
    expect(compressed.sort()).toEqual([
      "GET /api/activity",
      "GET /api/artifacts/:id",
      "GET /api/artifacts/:id/board/objects",
      "GET /api/artifacts/:id/board/snapshot",
      "GET /api/artifacts/:id/compare",
      "GET /api/artifacts/:id/doc/markdown",
      "GET /api/artifacts/:id/links",
      "GET /api/artifacts/:id/versions",
      "GET /api/artifacts/:id/versions/:n",
      "GET /api/artifacts/by-slug/:project/:slug",
      "GET /api/home",
      "GET /api/library/projects",
      "GET /api/library/projects/:project",
      "GET /api/library/projects/:project/:slug",
      "GET /api/library/projects/:project/:slug/pages/:page",
      "GET /api/library/projects/:project/:slug/read",
      "GET /api/library/search",
      "GET /api/projects",
      "GET /api/projects/:slug/artifacts",
      "GET /api/search",
      "GET /api/search/options",
      "GET /api/wikis/:slug",
    ]);
  });

  test("nor are small answers, ranges, pictures and event streams", async () => {
    expect(await encoding("/api/home?type=slides")).toBeNull();
    expect(await encoding("/api/home", { Range: "bytes=0-9" })).toBeNull();
    expect(await encoding(`/api/artifacts/${id}/r/${picture}?via=app`)).toBeNull();
    expect(await encoding(`/api/events?artifact=${id}`)).toBeNull();
    expect(await (await get("/api/home?type=slides")).json()).toEqual({
      waiting: [],
      recent: [],
      frontPage: [],
    });
  });
});
