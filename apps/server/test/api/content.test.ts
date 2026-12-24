import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { once } from "node:events";
import { connect } from "node:net";
import { ContentToken } from "@artifacts/schema";
import { anchorTag } from "../../src/content/anchor-html.ts";
import { RECHECK_MS } from "../../src/content/app.ts";
import { PIECE_BYTES } from "../../src/s3.ts";
import { claim, contentFor, OWNER, signIn, startTestServer, type TestServer } from "../helpers.ts";
import { file, hash, makeAccount, published } from "../publish-helper.ts";

describe("the content host", () => {
  let t: TestServer;
  let cookie: string;
  let ownerToken: string;
  let orgId: string;
  let id: string;
  beforeAll(async () => {
    t = await startTestServer();
    const owner = await claim(t);
    ownerToken = owner.token;
    orgId = owner.orgId;
    id = (await published(t, owner.token)).id;
    cookie = await signIn(t, OWNER.email, OWNER.password);
  });
  afterAll(() => t.stop());

  const mint = async (version = 1) => (await contentFor(t, id, { cookie }, version)).base;
  const get = (base: string, path: string, dest: string | null = "iframe", host = "content.test") =>
    fetch(`http://127.0.0.1:${t.server.ports.content}${new URL(base).pathname}${path}`, {
      headers: { Host: host, ...(dest ? { "Sec-Fetch-Dest": dest } : {}) },
    });

  test("serves a bundle file with every header in 03", async () => {
    const base = await mint();
    expect(base).toMatch(/^http:\/\/content\.test\/t\/.+\/v1\/$/);
    const response = await get(base, "index.html");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const csp = response.headers.get("content-security-policy") as string;
    expect(csp).toContain("default-src http://content.test");
    expect(csp).toContain("frame-ancestors http://viewer.test https://art.example.org");
    expect(csp).toContain("sandbox allow-scripts");
    expect(csp).not.toContain("allow-same-origin");
    // WebAssembly runs, for players like Rive's. Text still can't become JavaScript.
    expect(csp).toContain("script-src http://content.test 'unsafe-inline' 'wasm-unsafe-eval';");
    expect(csp).not.toContain("'unsafe-eval'");
  });

  test("injects the anchor script into HTML only and serves it with the content headers", async () => {
    const head = file(
      "head.html",
      '<!doctype html><html><head><script>const text = "</head>";</script></head><body>Page</body></html>',
    );
    const body = file("body.html", "<!doctype html><body><p>Page</p></body>");
    const plain = file("plain.txt", "<head></head>", "text/plain");
    const artifact = await published(t, ownerToken, { slug: "anchors", extra: [head, body, plain] });
    const content = await contentFor(t, artifact.id, { cookie });
    const withHead = await content.fetch("head.html");
    expect(await withHead.text()).toBe(head.body.replace("</script></head>", `</script>${anchorTag}</head>`));
    expect(withHead.headers.get("content-security-policy")).toContain("script-src http://content.test");
    expect(withHead.headers.get("cache-control")).toBe("no-store");
    expect(await (await content.fetch("body.html")).text()).toBe(
      body.body.replace("<body>", `<body>${anchorTag}`),
    );
    expect(await (await content.fetch("plain.txt")).text()).toBe(plain.body);

    const script = await get("http://content.test/", "_a/anchor.js", "script");
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("text/javascript");
    expect(script.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(script.headers.get("x-content-type-options")).toBe("nosniff");
    const code = await script.text();
    expect(code).toContain("anchor.pick");
    // Every free-form page loads it. 6 KB since it hands a page's links to the viewer (08, "Links").
    expect(code).toContain("link.hello");
    expect(Buffer.byteLength(code)).toBeLessThan(6144);
  });

  test("answers byte ranges, which Safari needs for media", async () => {
    const content = await contentFor(t, id, { cookie });
    const range = (bytes?: string) =>
      content.fetch("index.html", {
        headers: { "Sec-Fetch-Dest": "video", ...(bytes ? { Range: `bytes=${bytes}` } : {}) },
      });
    const full = await (await range()).text();
    const part = await range("0-3");
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 0-3/${full.length}`);
    expect(await part.text()).toBe(full.slice(0, 4));
    expect(await (await range("-2")).text()).toBe(full.slice(-2));
    expect((await range("999999-")).status).toBe(416);
  });

  test("a big file is read from the bucket in pieces, never whole", async () => {
    const piece = 8 * 1024 * 1024;
    const body = `${"0123456789abcdef".repeat(piece / 16 + 1000)}`; // A little over 8 MB.
    const movie = file("clip.bin", body, "video/mp4");
    const big = await published(t, ownerToken, { slug: "big", extra: [movie] });
    const content = await contentFor(t, big.id, { cookie });
    const range = (bytes: string) =>
      content.fetch("clip.bin", { headers: { "Sec-Fetch-Dest": "video", Range: `bytes=${bytes}` } });

    // "From here to the end" is what browsers ask first; the answer may be shorter than the file.
    const open = await range("0-");
    expect(open.status).toBe(206);
    expect(open.headers.get("content-range")).toBe(`bytes 0-${piece - 1}/${body.length}`);
    expect((await open.arrayBuffer()).byteLength).toBe(piece);

    const tail = await range(`${body.length - 5}-`);
    expect(tail.status).toBe(206);
    expect(await tail.text()).toBe(body.slice(-5));
    expect((await range(`${body.length}-`)).status).toBe(416);
  });

  test("a big file is sent as fast as it's read, not loaded whole", async () => {
    const pieces = 6;
    const line = "0123456789abcdef";
    const body = line.repeat((PIECE_BYTES / line.length) * (pieces - 1) + 10);
    const movie = file("long.bin", body, "application/octet-stream");
    const big = await published(t, ownerToken, { slug: "long", extra: [movie] });
    const content = await contentFor(t, big.id, { cookie });
    const { bucket } = t.server;
    const open = bucket.open.bind(bucket);
    const seen = { read: 0, stopped: false };
    // For the reader who stalls, the file goes on past its end: the first piece again, up to this many. A
    // system's own socket buffers take some of a response before the server feels a stalled reader, from a few
    // MiB to over a hundred depending on how the machine is set up, and this is more than any of them holds.
    const most = 40;
    let endless = false;
    Object.assign(bucket, {
      get: () => Promise.reject(new Error("read whole")),
      open: async (key: string) => {
        const object = await open(key);
        if (!object) return null;
        const counted = async function* () {
          let first: Uint8Array | undefined;
          try {
            for await (const piece of object.pieces) {
              first ??= piece;
              seen.read += 1;
              yield piece;
            }
            while (endless && first && seen.read < most) {
              seen.read += 1;
              yield first;
            }
          } finally {
            seen.stopped = true;
          }
        };
        return { ...object, pieces: counted() };
      },
    });
    try {
      const whole = await content.fetch("long.bin");
      expect(whole.status).toBe(200);
      expect(whole.headers.get("content-type")).toBe("application/octet-stream");
      expect(hash(await whole.text())).toBe(movie.sha256);
      expect(seen).toEqual({ read: pieces, stopped: true });

      // Someone who stops reading: the server stops too, and gives up when they leave.
      Object.assign(seen, { read: 0, stopped: false });
      endless = true;
      // A bare socket, because fetch reads ahead of whoever uses it.
      const socket = connect(t.server.ports.content, "127.0.0.1");
      const path = `${new URL(content.base).pathname}long.bin`;
      socket.write(`GET ${path} HTTP/1.1\r\nHost: content.test\r\nSec-Fetch-Dest: empty\r\n\r\n`);
      await once(socket, "data");
      socket.pause();
      await Bun.sleep(1000);
      // It read what the socket would take and no further: a server that read ahead would be at the end by now.
      expect(seen.read).toBeLessThan(most);
      expect(seen.stopped).toBe(false);
      socket.destroy();
      for (let i = 0; i < 100 && !seen.stopped; i++) await Bun.sleep(50);
      expect(seen.stopped).toBe(true);
      expect(seen.read).toBeLessThan(most);
    } finally {
      for (const method of ["get", "open"]) Reflect.deleteProperty(bucket, method);
    }
  }, 60_000);

  test("refuses a top-level page, and a request with no Sec-Fetch-Dest", async () => {
    const base = await mint();
    expect((await get(base, "index.html", "document")).status).toBe(403);
    expect((await get(base, "index.html", null)).status).toBe(403);
    expect((await get(base, "index.html", "style")).status).toBe(200);
    expect((await get(base, "index.html", "video")).status).toBe(200);
  });

  test("refuses other hosts, other versions and unknown paths", async () => {
    const base = await mint();
    expect((await get(base, "index.html", "iframe", "viewer.test")).status).toBe(421);
    expect((await get(base.replace("/v1/", "/v2/"), "index.html")).status).toBe(403);
    expect((await get(base, "nothing.html")).status).toBe(404);
    expect((await get(base, "constructor")).status).toBe(404);
    const [head] = base.split("/t/");
    expect((await get(`${head}/t/forged.token/v1/`, "index.html")).status).toBe(403);
  });

  test("an expired token stops working", async () => {
    const minted = await t.api(`/api/artifacts/${id}/content-token`, {
      method: "POST",
      cookie,
      json: { version: 1 },
    });
    const { base, expiresAt } = ContentToken.parse(await minted.json());
    t.clock.advance(new Date(expiresAt).getTime() - t.clock.now().getTime() - 1000);
    expect((await get(base, "index.html")).status).toBe(200);
    t.clock.advance(2000);
    expect((await get(base, "index.html")).status).toBe(403);
    cookie = await signIn(t, OWNER.email, OWNER.password);
  });

  test("access is re-checked: deleting, removing a version or a person stops open frames in seconds", async () => {
    const owner = await signIn(t, OWNER.email, OWNER.password);
    const post = (path: string) => t.api(path, { method: "POST", cookie: owner });
    const recheck = () => t.clock.advance(RECHECK_MS + 1);
    const artifact = await published(t, ownerToken, { slug: "recheck" });
    await published(t, ownerToken, { slug: "recheck", frameHash: hash("recheck v2") });
    const v1 = await contentFor(t, artifact.id, { cookie: owner }, 1);
    expect((await v1.fetch("index.html")).status).toBe(200);

    expect((await post(`/api/artifacts/${artifact.id}/delete`)).status).toBe(200);
    recheck();
    expect((await v1.fetch("index.html")).status).toBe(404);
    expect((await post(`/api/artifacts/${artifact.id}/undelete`)).status).toBe(200);
    recheck();
    expect((await v1.fetch("index.html")).status).toBe(200);

    expect((await post(`/api/artifacts/${artifact.id}/versions/1/delete`)).status).toBe(200);
    recheck();
    expect((await v1.fetch("index.html")).status).toBe(404);
    expect((await post(`/api/artifacts/${artifact.id}/versions/1/undelete`)).status).toBe(200);
    recheck();
    expect((await v1.fetch("index.html")).status).toBe(200);

    const member = await makeAccount(t, orgId, "member");
    const theirs = await contentFor(t, artifact.id, { cookie: member.cookie }, 1);
    expect((await theirs.fetch("index.html")).status).toBe(200);
    expect((await t.api(`/api/people/${member.id}`, { method: "DELETE", cookie: owner })).status).toBe(200);
    recheck();
    expect((await theirs.fetch("index.html")).status).toBe(404);
    expect((await v1.fetch("index.html")).status).toBe(200);
  });

  test("minting needs a browser caller and a live version", async () => {
    expect(
      (await t.api(`/api/artifacts/${id}/content-token`, { method: "POST", json: { version: 1 } })).status,
    ).toBe(401);
    expect(
      (await t.api(`/api/artifacts/${id}/content-token`, { method: "POST", cookie, json: { version: 99 } }))
        .status,
    ).toBe(404);
  });
});
