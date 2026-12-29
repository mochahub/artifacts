import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  AgentJob,
  ArtifactLinks,
  CLI_SCOPES,
  isBundlePath,
  isGenerated,
  PublishPrepared,
  PublishResult,
  SOURCE_FILE_MAX,
  SOURCE_JOBS_MAX,
  SOURCE_TEXT_MAX,
  type SourceAdded,
  WikiSpace,
} from "@artifacts/schema";
import { articleRecords, buildArticle } from "@artifacts/schema/article";
import { and, eq } from "drizzle-orm";
import { sha256 as sha256Hex } from "../../src/auth/secrets.ts";
import {
  artifacts,
  deliveries,
  oauthGrants,
  org,
  projectAccess,
  projects,
  tokens,
  versions,
} from "../../src/db/schema.ts";
import { findSourceOriginal, preserveSourceOriginals } from "../../src/wiki/originals.ts";
import {
  acceptInvite,
  claim,
  code,
  invite,
  joinAsGuest,
  json,
  OWNER,
  orgToken,
  signIn,
  startTestServer,
  type TestServer,
} from "../helpers.ts";
import { file as bundleFile, makePerson, publish } from "../publish-helper.ts";

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

function multipart(
  source: unknown,
  upload?: { name: string; bytes: Uint8Array | string; type?: string },
): FormData {
  const form = new FormData();
  form.set("source", typeof source === "string" ? source : JSON.stringify(source));
  if (upload) {
    const raw = typeof upload.bytes === "string" ? new TextEncoder().encode(upload.bytes) : upload.bytes;
    form.set("file", new File([raw], upload.name, { type: upload.type ?? "application/octet-stream" }));
  }
  return form;
}

test("a link keeps its original file set and older files have portable download names", () => {
  const file = { hash: sha256("A"), size: 1, type: "application/octet-stream" };
  const link = { wiki: { role: "source" as const, sources: [], origin: "https://example.com/" }, files: {} };
  expect(() => preserveSourceOriginals(link, {})).not.toThrow();
  expect(() => preserveSourceOriginals(link, { "source/notes.txt": file })).toThrow("original file");
  expect(findSourceOriginal({ 'source/a"b.pdf': file })?.name).toBe("a-b.pdf");
  expect(findSourceOriginal({ "source/notes.dat": file })?.name).toBe("source.bin");
});

describe("wiki sources", () => {
  let t: TestServer;
  let token: string;
  let orgId: string;
  let ownerId: string;
  let cookie: string;

  const createWiki = (slug: string, extra: Record<string, unknown> = {}, bearer = token) =>
    t.api("/api/wikis", { method: "POST", bearer, json: { slug, name: slug, ...extra } });

  const postSource = (
    wikiSlug: string,
    source: unknown,
    opts: {
      cookie?: string;
      bearer?: string;
      upload?: { name: string; bytes: Uint8Array | string; type?: string };
      headers?: Record<string, string>;
    } = {},
  ) =>
    t.api(`/api/wikis/${wikiSlug}/sources`, {
      method: "POST",
      cookie: opts.bearer ? undefined : (opts.cookie ?? cookie),
      bearer: opts.bearer,
      headers: {
        ...(opts.bearer ? {} : { "X-Artifacts-Request": "1" }),
        ...opts.headers,
      },
      body: multipart(source, opts.upload),
    });

  const articleHtml = async (artifactId: string, version = 1, asCookie = cookie) => {
    const res = await t.api(`/api/artifacts/${artifactId}/v/${version}/article/doc`, { cookie: asCookie });
    expect(res.status).toBe(200);
    return res.text();
  };

  beforeAll(async () => {
    t = await startTestServer();
    const claimed = await claim(t);
    token = claimed.token;
    orgId = claimed.orgId;
    ownerId = claimed.person.id;
    cookie = await signIn(t, OWNER.email, OWNER.password);
    expect((await createWiki("brain")).status).toBe(201);
  });
  afterAll(() => t.stop());

  describe("auth matrix and CSRF guards", () => {
    test("enforces browser-only, project.publish, org scope, and wiki kind across callers", async () => {
      const link = () => ({ id: Bun.randomUUIDv7(), kind: "link", url: "https://example.com/a" });

      // Anonymous -> 401
      const anon = await t.api("/api/wikis/brain/sources", {
        method: "POST",
        headers: { "X-Artifacts-Request": "1" },
        body: multipart(link()),
      });
      expect(anon.status).toBe(401);
      expect(await code(anon)).toBe("unauthenticated");

      // CLI token -> 403 forbidden
      const cli = await postSource("brain", link(), { bearer: token });
      expect(cli.status).toBe(403);
      expect(await code(cli)).toBe("forbidden");

      // Org token with full scopes -> 403 forbidden
      const orgTok = await orgToken(t, cookie, { scopes: ["read", "publish", "org"] });
      const orgRes = await postSource("brain", link(), { bearer: orgTok.token });
      expect(orgRes.status).toBe(403);
      expect(await code(orgRes)).toBe("forbidden");

      // OAuth token -> 401 unauthenticated (audience bound to /api/mcp)
      const oauthSecret = "art_test_oauth_source_token";
      const grantId = Bun.randomUUIDv7();
      const audience = "http://viewer.test/api/mcp";
      await t.server.db.insert(oauthGrants).values({
        id: grantId,
        orgId,
        personId: ownerId,
        clientId: "https://client.test/meta.json",
        clientName: "Test Client",
        audience,
        scopes: ["read", "publish", "edit"],
        createdAt: t.clock.now(),
      });
      await t.server.db.insert(tokens).values({
        id: Bun.randomUUIDv7(),
        orgId,
        kind: "oauth",
        personId: ownerId,
        grantId,
        name: "oauth",
        tokenHash: sha256Hex(oauthSecret),
        scopes: ["read", "publish", "edit"],
        audience,
        createdBy: ownerId,
        createdAt: t.clock.now(),
      });
      const oauthRes = await postSource("brain", link(), { bearer: oauthSecret });
      expect(oauthRes.status).toBe(401);

      // Reviewer in browser -> 403 on open wiki
      const revInvite = await invite(t, { cookie }, "reviewer-src@example.com", "reviewer");
      const reviewer = await acceptInvite(t, revInvite, "Reviewer");
      const revOpen = await postSource("brain", link(), { cookie: reviewer.cookie });
      expect(revOpen.status).toBe(403);
      expect(await code(revOpen)).toBe("forbidden");

      // Member in browser -> 201 on open wiki
      const memInvite = await invite(t, { cookie }, "member-src@example.com", "member");
      const member = await acceptInvite(t, memInvite, "Member");
      const memOpen = await postSource("brain", link(), { cookie: member.cookie });
      expect(memOpen.status).toBe(201);

      // Restricted wiki: member without grant -> 404; with edit grant -> 403; with publish grant -> 201
      expect((await createWiki("secret-wiki", { onlyMe: true })).status).toBe(201);
      const [secretWiki] = await t.server.db
        .select()
        .from(projects)
        .where(and(eq(projects.orgId, orgId), eq(projects.slug, "secret-wiki")));
      if (!secretWiki) throw new Error("missing secret wiki");
      const memNoGrant = await postSource("secret-wiki", link(), { cookie: member.cookie });
      expect(memNoGrant.status).toBe(404);
      const revNoGrant = await postSource("secret-wiki", link(), { cookie: reviewer.cookie });
      expect(revNoGrant.status).toBe(404);

      await t.server.db.insert(projectAccess).values({
        id: Bun.randomUUIDv7(),
        orgId,
        projectId: secretWiki.id,
        personId: member.person.id,
        permission: "edit",
        grantedBy: ownerId,
      });
      expect((await postSource("secret-wiki", link(), { cookie: member.cookie })).status).toBe(403);
      await t.server.db
        .update(projectAccess)
        .set({ permission: "publish" })
        .where(and(eq(projectAccess.projectId, secretWiki.id), eq(projectAccess.personId, member.person.id)));
      expect((await postSource("secret-wiki", link(), { cookie: member.cookie })).status).toBe(201);

      // Guest -> 404
      const created = (await memOpen.json()) as SourceAdded;
      const share = await t.api(`/api/artifacts/${created.id}/link`, {
        method: "PUT",
        cookie,
        json: { permission: "comment" },
      });
      expect(share.status).toBe(200);
      const { link: shareLink } = (await share.json()) as { link: { url: string } };
      const guestCookie = await joinAsGuest(t, shareLink.url, "Guest");
      const guestRes = await postSource("brain", link(), { cookie: guestCookie });
      expect(guestRes.status).toBe(404);

      // Non-wiki project -> 404
      await publish(t, token, { project: "plain-proj", slug: "item" });
      const nonWiki = await postSource("plain-proj", link());
      expect(nonWiki.status).toBe(404);

      // Another organization's wiki -> 404
      const otherOrgId = Bun.randomUUIDv7();
      await t.server.db.insert(org).values({
        id: otherOrgId,
        name: "Other Org",
        homeDomain: "other.test",
        settings: {},
        pseudonymKey: new Uint8Array(32),
      });
      await t.server.db.insert(projects).values({
        id: Bun.randomUUIDv7(),
        orgId: otherOrgId,
        slug: "other-org-wiki",
        name: "Other",
        kind: "wiki",
        restricted: false,
      });
      expect((await postSource("other-org-wiki", link())).status).toBe(404);
    });

    test("requires allowed Origin + X-Artifacts-Request: 1 + multipart/form-data only on source POST", async () => {
      const payload = () => ({ id: Bun.randomUUIDv7(), kind: "link", url: "https://example.com/csrf" });
      const base = `http://127.0.0.1:${t.server.ports.viewer}`;

      // Missing X-Artifacts-Request: 1 -> csrf
      const noHeader = await fetch(`${base}/api/wikis/brain/sources`, {
        method: "POST",
        headers: { Host: "viewer.test", Cookie: cookie, Origin: "http://viewer.test" },
        body: multipart(payload()),
      });
      expect(noHeader.status).toBe(403);
      expect(await code(noHeader)).toBe("csrf");

      // Wrong X-Artifacts-Request value -> csrf
      const badHeader = await fetch(`${base}/api/wikis/brain/sources`, {
        method: "POST",
        headers: {
          Host: "viewer.test",
          Cookie: cookie,
          Origin: "http://viewer.test",
          "X-Artifacts-Request": "2",
        },
        body: multipart(payload()),
      });
      expect(badHeader.status).toBe(403);
      expect(await code(badHeader)).toBe("csrf");

      // Missing Origin -> csrf
      const noOrigin = await fetch(`${base}/api/wikis/brain/sources`, {
        method: "POST",
        headers: { Host: "viewer.test", Cookie: cookie, "X-Artifacts-Request": "1" },
        body: multipart(payload()),
      });
      expect(noOrigin.status).toBe(403);
      expect(await code(noOrigin)).toBe("csrf");

      // Disallowed Origin -> csrf
      const evilOrigin = await fetch(`${base}/api/wikis/brain/sources`, {
        method: "POST",
        headers: {
          Host: "viewer.test",
          Cookie: cookie,
          Origin: "http://evil.test",
          "X-Artifacts-Request": "1",
        },
        body: multipart(payload()),
      });
      expect(evilOrigin.status).toBe(403);
      expect(await code(evilOrigin)).toBe("csrf");

      // Other form content-types even WITH X-Artifacts-Request: 1 -> csrf
      for (const type of ["application/x-www-form-urlencoded", "text/plain"]) {
        const res = await fetch(`${base}/api/wikis/brain/sources`, {
          method: "POST",
          headers: {
            Host: "viewer.test",
            Cookie: cookie,
            Origin: "http://viewer.test",
            "X-Artifacts-Request": "1",
            "Content-Type": type,
          },
          body: "source={}",
        });
        expect(res.status).toBe(403);
        expect(await code(res)).toBe("csrf");
      }

      // JSON without X-Artifacts-Request: 1 -> csrf; JSON with header -> 400 invalid
      const jsonNoHeader = await fetch(`${base}/api/wikis/brain/sources`, {
        method: "POST",
        headers: {
          Host: "viewer.test",
          Cookie: cookie,
          Origin: "http://viewer.test",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload()),
      });
      expect(jsonNoHeader.status).toBe(403);
      expect(await code(jsonNoHeader)).toBe("csrf");

      const jsonWithHeader = await fetch(`${base}/api/wikis/brain/sources`, {
        method: "POST",
        headers: {
          Host: "viewer.test",
          Cookie: cookie,
          Origin: "http://viewer.test",
          "X-Artifacts-Request": "1",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload()),
      });
      expect(jsonWithHeader.status).toBe(400);
      expect(await code(jsonWithHeader)).toBe("invalid");

      // Other routes STILL reject multipart/form-data even with X-Artifacts-Request: 1
      const otherRoute = await fetch(`${base}/api/teams`, {
        method: "POST",
        headers: {
          Host: "viewer.test",
          Cookie: cookie,
          Origin: "http://viewer.test",
          "X-Artifacts-Request": "1",
        },
        body: multipart({ name: "Sneaky" }),
      });
      expect(otherRoute.status).toBe(403);
      expect(await code(otherRoute)).toBe("csrf");
    });
  });

  describe("input validation, readLimited, and filename rules", () => {
    test("validates links, drops fragments, rejects bad schemes/credentials, and never fetches", async () => {
      let hits = 0;
      const trap = createServer((_req, res) => {
        hits += 1;
        res.end("never");
      });
      await new Promise<void>((resolve) => trap.listen(0, "127.0.0.1", () => resolve()));
      const port = (trap.address() as { port: number }).port;
      try {
        const id = Bun.randomUUIDv7();
        const ok = await postSource("brain", {
          id,
          kind: "link",
          url: `http://127.0.0.1:${port}/report/q3?x=1#secret-fragment`,
          outside: false,
        });
        expect(ok.status).toBe(201);
        expect(hits).toBe(0);
        const added = (await ok.json()) as SourceAdded;
        expect(added.slug).toBe(`source-${id.replace(/-/g, "")}`);
        expect(added.title).toBe(`127.0.0.1:${port}/report/q3`);
        const links = ArtifactLinks.parse(
          await (await t.api(`/api/artifacts/${added.id}/links`, { cookie })).json(),
        );
        expect(links.origin).toBe(`http://127.0.0.1:${port}/report/q3?x=1`);
        expect(links.untrusted).toBe(true);
        expect(links.original).toBeNull();
      } finally {
        trap.close();
      }

      for (const badUrl of [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "file:///etc/passwd",
        "ftp://example.com/a",
        "https://user:pass@example.com/a",
        "https://user@example.com/a",
        "https://:@example.com/a",
        "https://example.com/a\nb",
        `https://example.com/${"a".repeat(2000)}`,
        "not a url",
      ]) {
        const res = await postSource("brain", { id: Bun.randomUUIDv7(), kind: "link", url: badUrl });
        expect(res.status).toBe(400);
        expect(await code(res)).toBe("invalid");
      }
    });

    test("rejects oversized text/files, bad extensions, invalid UTF-8, and chunked bodies over limit", async () => {
      // Text > 1 MiB -> 413
      const bigText = await postSource("brain", {
        id: Bun.randomUUIDv7(),
        kind: "text",
        text: "a".repeat(SOURCE_TEXT_MAX + 1),
      });
      expect(bigText.status).toBe(413);
      expect(await code(bigText)).toBe("too_large");

      // Empty text -> 400
      expect(
        (await postSource("brain", { id: Bun.randomUUIDv7(), kind: "text", text: "   \n  " })).status,
      ).toBe(400);

      // Disallowed file extensions -> 400
      for (const name of ["evil.exe", "evil.js", "evil.svg", "evil.htm", "evil.pdf.exe", "noext"]) {
        const res = await postSource(
          "brain",
          { id: Bun.randomUUIDv7(), kind: "file" },
          { upload: { name, bytes: "hello" } },
        );
        expect(res.status).toBe(400);
        expect(await code(res)).toBe("invalid");
      }

      // Empty file -> 400
      expect(
        (
          await postSource(
            "brain",
            { id: Bun.randomUUIDv7(), kind: "file" },
            { upload: { name: "empty.pdf", bytes: new Uint8Array(0) } },
          )
        ).status,
      ).toBe(400);

      // Invalid UTF-8 in .txt -> 400
      expect(
        (
          await postSource(
            "brain",
            { id: Bun.randomUUIDv7(), kind: "file" },
            { upload: { name: "bad.txt", bytes: new Uint8Array([0xff, 0xfe, 0xfd]) } },
          )
        ).status,
      ).toBe(400);

      // .pdf over 10 MiB -> 413
      const bigPdf = await postSource(
        "brain",
        { id: Bun.randomUUIDv7(), kind: "file" },
        { upload: { name: "huge.pdf", bytes: new Uint8Array(SOURCE_FILE_MAX + 1) } },
      );
      expect(bigPdf.status).toBe(413);
      expect(await code(bigPdf)).toBe("too_large");

      // Chunked stream WITHOUT Content-Length exceeding MULTIPART_MAX_BYTES -> 413 via readLimited
      const boundary = "----chunkedlimit";
      const total = SOURCE_FILE_MAX + 128 * 1024;
      let sent = 0;
      const chunk = new Uint8Array(64 * 1024).fill(65);
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= total) {
            controller.close();
            return;
          }
          sent += chunk.byteLength;
          controller.enqueue(chunk);
        },
      });
      const chunked = await fetch(`http://127.0.0.1:${t.server.ports.viewer}/api/wikis/brain/sources`, {
        method: "POST",
        headers: {
          Host: "viewer.test",
          Cookie: cookie,
          Origin: "http://viewer.test",
          "X-Artifacts-Request": "1",
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
        },
        body: stream,
      });
      expect(chunked.status).toBe(413);
      expect(await code(chunked)).toBe("too_large");
    });

    test("sanitizes hostile filenames into pull-safe single names under source/", async () => {
      const cases = [
        { raw: "../../etc/passwd.txt", expected: "passwd.txt" },
        { raw: "CLAUDE.md", expected: "source-CLAUDE.md" },
        { raw: "CLAUDE\u200b.md", expected: "source-CLAUDE.md" },
        { raw: "AGENTS.override.md", expected: "source-AGENTS.override.md" },
        { raw: ".hidden.txt", expected: "hidden.txt" },
        { raw: "__board-evil.html", expected: "source-__board-evil.html" },
        { raw: "CON.pdf", expected: "source-CON.pdf" },
        { raw: 'bad"quote;semi\r\n.pdf', expected: "bad-22quote-semi-0D-0A.pdf" },
      ];
      for (const item of cases) {
        const res = await postSource(
          "brain",
          { id: Bun.randomUUIDv7(), kind: "file" },
          { upload: { name: item.raw, bytes: "payload" } },
        );
        expect(res.status).toBe(201);
        const added = (await res.json()) as SourceAdded;
        const links = ArtifactLinks.parse(
          await (await t.api(`/api/artifacts/${added.id}/links`, { cookie })).json(),
        );
        expect(links.original?.name).toBe(item.expected);
        const path = `source/${links.original?.name}`;
        expect(isBundlePath(path)).toBe(true);
        expect(isGenerated(path)).toBe(false);
        expect(links.original?.name.includes("/")).toBe(false);
        expect(links.original?.name.startsWith(".")).toBe(false);
      }
    });
  });

  describe("page building, visibility, fallback, and safe downloads", () => {
    test("builds link, text, .md/.txt, and .pdf/.html sources with exact flags and fallbacks", async () => {
      // 1. Explicit-title link source
      const linkId = Bun.randomUUIDv7();
      const linkRes = await postSource("brain", {
        id: linkId,
        kind: "link",
        url: "https://example.com/pricing_(v2)#top",
        title: "Q3 Pricing",
        note: "Check <script>alert(1)</script> and ![x](missing.png)",
      });
      expect(linkRes.status).toBe(201);
      const linkAdded = (await linkRes.json()) as SourceAdded;
      expect(linkAdded.slug).toBe("q3-pricing");
      expect(linkAdded.title).toBe("Q3 Pricing");
      expect(AgentJob.parse(linkAdded.job).id).toBe(linkId);
      const [linkRow] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, linkAdded.id));
      expect(linkRow?.agentMaintained).toBe(true);
      const linkHtml = await articleHtml(linkAdded.id);
      expect(linkHtml).toContain('href="https://example.com/pricing_(v2)"');
      expect(linkHtml).toContain("&#x3C;script>alert(1)&#x3C;/script>");
      expect(linkHtml).not.toContain("<script>");

      // Explicit title "Rules" must never steal the wiki's rules slug
      const rulesSrc = await postSource("brain", {
        id: Bun.randomUUIDv7(),
        kind: "link",
        url: "https://example.com/rules",
        title: "Rules",
      });
      expect(rulesSrc.status).toBe(201);
      expect(((await rulesSrc.json()) as SourceAdded).slug).not.toBe("rules");

      // 2. Text source: keeps line breaks, shows raw HTML as text, agentMaintained=false, exact original
      const rawText = "First line\nSecond line with <b>raw</b> and <script>alert(1)</script>\n\n**Bold**";
      const textId = Bun.randomUUIDv7();
      const textRes = await postSource("brain", {
        id: textId,
        kind: "text",
        text: rawText,
        note: "Team note",
        outside: false,
      });
      expect(textRes.status).toBe(201);
      const textAdded = (await textRes.json()) as SourceAdded;
      expect(textAdded.slug).toBe(`source-${textId.replace(/-/g, "")}`);
      expect(textAdded.title).toBe("First line");
      const [textRow] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, textAdded.id));
      expect(textRow?.agentMaintained).toBe(false);
      const textHtml = await articleHtml(textAdded.id);
      expect(textHtml).toContain("<br>");
      expect(textHtml).toContain("&#x3C;b>raw&#x3C;/b>");
      expect(textHtml).toContain("&#x3C;script>alert(1)&#x3C;/script>");
      expect(textHtml).toContain("<strong>Bold</strong>");
      expect(textHtml).not.toContain("<script>");
      const textLinks = ArtifactLinks.parse(
        await (await t.api(`/api/artifacts/${textAdded.id}/links`, { cookie })).json(),
      );
      expect(textLinks.untrusted).toBe(false);
      expect(textLinks.original).toEqual({
        name: "original.txt",
        size: Buffer.byteLength(rawText),
        url: `/api/artifacts/${textAdded.id}/r/${sha256(rawText)}`,
      });

      // 3. Text that fails buildArticle (missing image / embed / deep nesting) falls back to plain paragraphs
      for (const tricky of [
        "Before\n![missing](nope.png)\nAfter",
        'Before\n::frame{ref="a/b/c"}\nAfter',
        `${"> ".repeat(40)}very deep quote\nsecond line`,
      ]) {
        const res = await postSource("brain", {
          id: Bun.randomUUIDv7(),
          kind: "text",
          text: tricky,
          outside: true,
        });
        expect(res.status).toBe(201);
        const added = (await res.json()) as SourceAdded;
        const html = await articleHtml(added.id);
        expect(html).toContain("<p ");
        expect(html).toContain("<br>");
        const links = ArtifactLinks.parse(
          await (await t.api(`/api/artifacts/${added.id}/links`, { cookie })).json(),
        );
        expect(links.untrusted).toBe(true);
        expect(links.original?.url).toBe(`/api/artifacts/${added.id}/r/${sha256(tricky)}`);
      }

      // 4. .md file: rendered as Markdown, agentMaintained=false
      const mdBytes = "# Heading\nLine 1\nLine 2";
      const mdRes = await postSource(
        "brain",
        { id: Bun.randomUUIDv7(), kind: "file", outside: false },
        { upload: { name: "Résumé – Zoë.md", bytes: mdBytes, type: "text/markdown" } },
      );
      expect(mdRes.status).toBe(201);
      const mdAdded = (await mdRes.json()) as SourceAdded;
      expect(mdAdded.title).toBe("Résumé – Zoë.md");
      const [mdRow] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, mdAdded.id));
      expect(mdRow?.agentMaintained).toBe(false);
      expect(await articleHtml(mdAdded.id)).toContain("<h1");

      // 5. .html & .pdf files: never parsed by server, agentMaintained=true, stored as octet-stream
      const evilHtml = "<html><body><script>alert('xss')</script><h1>Secret</h1></body></html>";
      const htmlRes = await postSource(
        "brain",
        { id: Bun.randomUUIDv7(), kind: "file", note: "Uploaded HTML", outside: true },
        { upload: { name: "folder/会議メモ.html", bytes: evilHtml, type: "text/html" } },
      );
      expect(htmlRes.status).toBe(201);
      const htmlAdded = (await htmlRes.json()) as SourceAdded;
      const [htmlRow] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, htmlAdded.id));
      expect(htmlRow?.agentMaintained).toBe(true);
      const rendered = await articleHtml(htmlAdded.id);
      expect(htmlAdded.title).toBe("会議メモ.html");
      expect(rendered).toContain("会議メモ.html");
      expect(rendered).toContain("Uploaded HTML");
      expect(rendered).not.toContain("Secret");
      expect(rendered).not.toContain("<script>");
      const [htmlVer] = await t.server.db
        .select()
        .from(versions)
        .where(and(eq(versions.artifactId, htmlAdded.id), eq(versions.n, 1)));
      expect(htmlVer?.files["source/source.html"]?.type).toBe("application/octet-stream");
    });

    test("safe download forces application/octet-stream attachment even when identical bytes exist as SVG/HTML", async () => {
      const svgPayload = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
      // First publish the EXACT same bytes in another artifact as image/svg+xml so the blob is deduplicated.
      await publish(t, token, {
        project: "dedup-other",
        slug: "svg-holder",
        extra: [bundleFile("pic.svg", svgPayload, "image/svg+xml")],
      });

      const res = await postSource(
        "brain",
        { id: Bun.randomUUIDv7(), kind: "file", outside: true },
        { upload: { name: "sneaky.html", bytes: svgPayload, type: "image/svg+xml" } },
      );
      expect(res.status).toBe(201);
      const added = (await res.json()) as SourceAdded;
      const links = ArtifactLinks.parse(
        await (await t.api(`/api/artifacts/${added.id}/links`, { cookie })).json(),
      );
      expect(links.original).toEqual({
        name: "sneaky.html",
        size: Buffer.byteLength(svgPayload),
        url: `/api/artifacts/${added.id}/r/${sha256(svgPayload)}`,
      });
      const originalUrl = links.original?.url;
      if (!originalUrl) throw new Error("missing original url");

      for (const url of [originalUrl, `${originalUrl}?via=app`]) {
        const dl = await t.api(url, { cookie, redirect: "manual" });
        expect(dl.status).toBe(302);
        const target = dl.headers.get("location") as string;
        const fetched = await fetch(target);
        expect(fetched.status).toBe(200);
        expect(fetched.headers.get("content-type")).toBe("application/octet-stream");
        expect(fetched.headers.get("content-disposition")).toBe('attachment; filename="sneaky.html"');
        expect(await fetched.text()).toBe(svgPayload);
      }
    });

    test("follows org defaultVisibility for newly created sources", async () => {
      const other = await makePerson(t, orgId, "member");
      const [currentOrg] = await t.server.db.select().from(org).where(eq(org.id, orgId));
      if (!currentOrg) throw new Error("missing org");
      await t.server.db
        .update(org)
        .set({ settings: { ...currentOrg.settings, defaultVisibility: "me" } })
        .where(eq(org.id, orgId));
      try {
        const res = await postSource("brain", {
          id: Bun.randomUUIDv7(),
          kind: "text",
          text: "Private evidence",
          title: "Private Source",
        });
        expect(res.status).toBe(201);
        const added = (await res.json()) as SourceAdded;
        expect((await t.api(`/api/artifacts/${added.id}/links`, { bearer: other.token })).status).toBe(404);
        const otherSpace = WikiSpace.parse(
          await (await t.api("/api/wikis/brain", { bearer: other.token })).json(),
        );
        expect(otherSpace.sources.some((s) => s.slug === added.slug)).toBe(false);
        const ownerSpace = WikiSpace.parse(await (await t.api("/api/wikis/brain", { cookie })).json());
        expect(ownerSpace.sources.some((s) => s.slug === added.slug)).toBe(true);
      } finally {
        await t.server.db.update(org).set({ settings: currentOrg.settings }).where(eq(org.id, orgId));
      }
    });
  });

  describe("preserving exact originals across edits and republishes", () => {
    test("checkpoints preserve exact original bytes and republish refuses dropping/replacing originals", async () => {
      const originalText = "Exact evidence line 1\nExact evidence line 2";
      const created = (await (
        await postSource("brain", {
          id: Bun.randomUUIDv7(),
          kind: "text",
          text: originalText,
          title: "Preserved Evidence",
        })
      ).json()) as SourceAdded;

      const originalHash = sha256(originalText);
      const originalSize = Buffer.byteLength(originalText);

      // Edit via doc ops + checkpoint -> v2 keeps exact source/original.txt
      const edit = await t.api(`/api/artifacts/${created.id}/doc/ops`, {
        method: "POST",
        cookie,
        json: {
          ops: [{ op: "insert", after: null, markdown: "Edited summary of evidence" }],
        },
      });
      expect(edit.status).toBe(200);
      const cp = await t.api(`/api/artifacts/${created.id}/doc/checkpoint`, {
        method: "POST",
        cookie,
        json: { name: "Refine summary" },
      });
      expect(cp.status).toBe(200);

      const [v2] = await t.server.db
        .select()
        .from(versions)
        .where(and(eq(versions.artifactId, created.id), eq(versions.n, 2)));
      expect(v2?.files["source/original.txt"]).toEqual({
        hash: originalHash,
        size: originalSize,
        type: "application/octet-stream",
      });
      const linksAfterEdit = ArtifactLinks.parse(
        await (await t.api(`/api/artifacts/${created.id}/links`, { cookie })).json(),
      );
      expect(linksAfterEdit.original).toEqual({
        name: "original.txt",
        size: originalSize,
        url: `/api/artifacts/${created.id}/r/${originalHash}`,
      });

      // Helper to attempt a raw publish onto the source artifact
      const attemptRepublish = async (extraFiles: { path: string; body: string; type: string }[]) => {
        const md = "# Republished";
        const built = buildArticle({
          project: "brain",
          path: "doc.md",
          source: md,
          readFile: () => "",
          blobHash: () => undefined,
          frameHash: () => undefined,
          mermaid: new Map(),
        });
        const manifest = JSON.stringify({
          project: "brain",
          slug: created.slug,
          title: created.title,
          wiki: { role: "source", sources: [] },
          pages: [{ id: "doc", kind: "article", src: "doc.md", title: created.title }],
        });
        const all = [
          bundleFile("doc.md", md, "text/markdown"),
          bundleFile("artifact.json", manifest, "application/json"),
          bundleFile("__articles/doc.html", built.html, "text/html; charset=utf-8"),
          ...extraFiles.map((f) => bundleFile(f.path, f.body, f.type)),
        ];
        const prepRes = await t.api("/api/publish/prepare", {
          method: "POST",
          bearer: token,
          json: {
            project: "brain",
            slug: created.slug,
            title: created.title,
            files: all.map(({ path, sha256: h, size, type }) => ({ path, sha256: h, size, type })),
          },
        });
        expect(prepRes.status).toBe(200);
        const prepared = PublishPrepared.parse(await prepRes.json());
        for (const upload of prepared.missing) {
          const item = all.find((f) => f.sha256 === upload.sha256);
          if (!item) throw new Error("missing staged item");
          const put = await fetch(upload.url, {
            method: "PUT",
            headers: upload.headers,
            body: item.body,
          });
          expect([200, 412]).toContain(put.status);
        }
        const article = articleRecords(built, {
          id: "doc",
          title: created.title,
          group: null,
          position: 0,
          htmlHash: all[2]?.sha256,
          theme: null,
        });
        return t.api("/api/publish/commit", {
          method: "POST",
          bearer: token,
          json: {
            uploadId: prepared.uploadId,
            wiki: { role: "source", sources: [] },
            files: Object.fromEntries(
              all.map((f) => [f.path, { hash: f.sha256, size: f.size, type: f.type }]),
            ),
            pages: [article.page],
            frames: [],
            blocks: article.blocks,
          },
        });
      };

      // Dropping source/original.txt -> 409 conflict
      const dropped = await attemptRepublish([]);
      expect(dropped.status).toBe(409);
      expect(await code(dropped)).toBe("conflict");

      // Replacing source/original.txt with altered bytes -> 409 conflict
      const replaced = await attemptRepublish([
        { path: "source/original.txt", body: "Tampered bytes", type: "application/octet-stream" },
      ]);
      expect(replaced.status).toBe(409);
      expect(await code(replaced)).toBe("conflict");

      // Adding a competing source/second.txt -> 409 conflict
      const extra = await attemptRepublish([
        { path: "source/original.txt", body: originalText, type: "application/octet-stream" },
        { path: "source/second.txt", body: "extra", type: "application/octet-stream" },
      ]);
      expect(extra.status).toBe(409);
      expect(await code(extra)).toBe("conflict");

      // Keeping exact original bytes (even if client declared text/html) -> succeeds & keeps octet-stream
      const kept = await attemptRepublish([
        { path: "source/original.txt", body: originalText, type: "text/html" },
      ]);
      expect(kept.status).toBe(200);
      const published = PublishResult.parse(await kept.json());
      const [v3] = await t.server.db
        .select()
        .from(versions)
        .where(and(eq(versions.artifactId, created.id), eq(versions.n, published.version)));
      expect(v3?.files["source/original.txt"]).toEqual({
        hash: originalHash,
        size: originalSize,
        type: "application/octet-stream",
      });
    });
  });

  describe("idempotency, concurrent retries, and 20 open source limit", () => {
    test("deduplicates sequential and concurrent retries, rejects cross-user/wiki/kind reuse without leaks", async () => {
      expect((await createWiki("second-wiki")).status).toBe(201);
      const retryInvite = await invite(t, { cookie }, "retry-owner@example.com", "member");
      const retryUser = await acceptInvite(t, retryInvite, "Retry Owner");
      const id = Bun.randomUUIDv7();

      // Concurrent retries with the exact same id -> one 201, others 200, single artifact and single job
      const concurrent = await Promise.all([
        postSource(
          "brain",
          { id, kind: "link", url: "https://example.com/concurrent", title: "Concurrent" },
          { cookie: retryUser.cookie },
        ),
        postSource(
          "brain",
          { id, kind: "link", url: "https://example.com/concurrent", title: "Concurrent" },
          { cookie: retryUser.cookie },
        ),
        postSource(
          "brain",
          { id, kind: "link", url: "https://example.com/concurrent", title: "Concurrent" },
          { cookie: retryUser.cookie },
        ),
      ]);
      const statuses = concurrent.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 200, 201]);
      const bodies = (await Promise.all(concurrent.map((r) => r.json()))) as SourceAdded[];
      const firstBody = bodies[0];
      if (!firstBody) throw new Error("missing body");
      expect(new Set(bodies.map((b) => b.id)).size).toBe(1);
      expect(new Set(bodies.map((b) => b.slug)).size).toBe(1);
      expect(new Set(bodies.map((b) => b.job.id)).size).toBe(1);

      const jobRows = await t.server.db.select().from(deliveries).where(eq(deliveries.id, id));
      expect(jobRows).toHaveLength(1);
      expect(jobRows[0]).toMatchObject({
        id,
        orgId,
        artifactId: firstBody.id,
        kind: "source",
        requestedBy: retryUser.person.id,
      });
      expect(["pending", "waiting"]).toContain(jobRows[0]?.status ?? "");

      // Sequential repeat -> 200 with exact same result
      const repeat = await postSource(
        "brain",
        {
          id,
          kind: "link",
          url: "https://example.com/concurrent",
          title: "Concurrent",
        },
        { cookie: retryUser.cookie },
      );
      expect(repeat.status).toBe(200);
      expect(((await repeat.json()) as SourceAdded).id).toBe(firstBody.id);

      // Same id for a different wiki -> 409 conflict without details
      const diffWiki = await postSource(
        "second-wiki",
        {
          id,
          kind: "link",
          url: "https://example.com/other",
        },
        { cookie: retryUser.cookie },
      );
      expect(diffWiki.status).toBe(409);
      const diffWikiBody = await diffWiki.text();
      expect(diffWikiBody).not.toContain(firstBody.id);
      expect(diffWikiBody).not.toContain("Concurrent");

      // Same id from a different person -> 409 conflict without details
      const otherInvite = await invite(t, { cookie }, "other-retry@example.com", "member");
      const otherPerson = await acceptInvite(t, otherInvite, "Other Person");
      const diffPerson = await postSource(
        "brain",
        { id, kind: "link", url: "https://example.com/other" },
        { cookie: otherPerson.cookie },
      );
      expect(diffPerson.status).toBe(409);
      const diffPersonBody = await diffPerson.text();
      expect(diffPersonBody).not.toContain(firstBody.id);
      expect(diffPersonBody).not.toContain("Concurrent");

      // Same id already used by a non-source delivery -> 409 conflict
      const delegateId = Bun.randomUUIDv7();
      await t.server.db.insert(deliveries).values({
        id: delegateId,
        orgId,
        artifactId: firstBody.id,
        kind: "delegate",
        status: "pending",
        requestedBy: retryUser.person.id,
        job: { goal: "Existing delegate" },
      });
      const clashKind = await postSource(
        "brain",
        {
          id: delegateId,
          kind: "link",
          url: "https://example.com/clash",
        },
        { cookie: retryUser.cookie },
      );
      expect(clashKind.status).toBe(409);
      expect(await code(clashKind)).toBe("conflict");
    });

    test("enforces 20 open source jobs per person atomically, allowing retries and other people", async () => {
      const capInvite = await invite(t, { cookie }, "capped@example.com", "member");
      const capped = await acceptInvite(t, capInvite, "Capped");
      const peerInvite = await invite(t, { cookie }, "peer@example.com", "member");
      const peer = await acceptInvite(t, peerInvite, "Peer");

      const ids: string[] = [];
      for (let i = 0; i < SOURCE_JOBS_MAX; i++) {
        const id = Bun.randomUUIDv7();
        ids.push(id);
        const res = await postSource(
          "brain",
          { id, kind: "link", url: `https://example.com/cap/${i}` },
          { cookie: capped.cookie },
        );
        expect(res.status).toBe(201);
      }

      const [brainProject] = await t.server.db
        .select()
        .from(projects)
        .where(and(eq(projects.orgId, orgId), eq(projects.slug, "brain")));
      if (!brainProject) throw new Error("missing brain project");
      const beforeCount = (
        await t.server.db.select().from(artifacts).where(eq(artifacts.projectId, brainProject.id))
      ).length;

      // 21st distinct source fails with jobs_full and rolls back artifact creation
      const over = await postSource(
        "brain",
        { id: Bun.randomUUIDv7(), kind: "link", url: "https://example.com/cap/over" },
        { cookie: capped.cookie },
      );
      expect(over.status).toBe(409);
      const overBody = await json<{ error: { code: string; details: { reason: string } } }>(over);
      expect(overBody.error.code).toBe("conflict");
      expect(overBody.error.details.reason).toBe("jobs_full");

      const afterCount = (
        await t.server.db.select().from(artifacts).where(eq(artifacts.projectId, brainProject.id))
      ).length;
      expect(afterCount).toBe(beforeCount);

      // Retrying an already-queued id still succeeds with 200 even at the cap
      const firstId = ids[0] ?? "";
      const retryAtCap = await postSource(
        "brain",
        { id: firstId, kind: "link", url: "https://example.com/cap/0" },
        { cookie: capped.cookie },
      );
      expect(retryAtCap.status).toBe(200);

      // Another person has their own 20-job allowance
      const peerRes = await postSource(
        "brain",
        { id: Bun.randomUUIDv7(), kind: "link", url: "https://example.com/peer" },
        { cookie: peer.cookie },
      );
      expect(peerRes.status).toBe(201);

      // Once one open source job finishes, the capped person can queue another
      await t.server.db
        .update(deliveries)
        .set({ status: "sent", finishedAt: t.clock.now(), outcome: "done" })
        .where(eq(deliveries.id, firstId));
      const freed = await postSource(
        "brain",
        { id: Bun.randomUUIDv7(), kind: "link", url: "https://example.com/cap/after-done" },
        { cookie: capped.cookie },
      );
      expect(freed.status).toBe(201);
    });
  });

  describe("WikiPage.citedBy, WikiPage.job, and ArtifactLinks.original", () => {
    test("counts visible non-archived citing pages in citedBy and wires jobsOn on wikiSpace", async () => {
      expect((await createWiki("cite-wiki")).status).toBe(201);
      const other = await makePerson(t, orgId, "member");
      const citeInvite = await invite(t, { cookie }, "cite-author@example.com", "member");
      const citeAuthor = await acceptInvite(t, citeInvite, "Cite Author");
      const srcId = Bun.randomUUIDv7();
      const srcRes = await postSource(
        "cite-wiki",
        {
          id: srcId,
          kind: "text",
          text: "Primary source data",
          title: "Primary Data",
        },
        { cookie: citeAuthor.cookie },
      );
      expect(srcRes.status).toBe(201);
      const src = (await srcRes.json()) as SourceAdded;

      const publishPage = async (
        slug: string,
        opts: { sources?: string[]; visibility?: "me" | "org"; bearer?: string } = {},
      ) => {
        const md = `# ${slug}`;
        const built = buildArticle({
          project: "cite-wiki",
          path: "doc.md",
          source: md,
          readFile: () => "",
          blobHash: () => undefined,
          frameHash: () => undefined,
          mermaid: new Map(),
        });
        const manifest = JSON.stringify({
          project: "cite-wiki",
          slug,
          title: slug,
          wiki: { role: "page", sources: opts.sources ?? [] },
          pages: [{ id: "doc", kind: "article", src: "doc.md", title: slug }],
        });
        const all = [
          bundleFile("doc.md", md, "text/markdown"),
          bundleFile("artifact.json", manifest, "application/json"),
          bundleFile("__articles/doc.html", built.html, "text/html; charset=utf-8"),
        ];
        const prep = PublishPrepared.parse(
          await (
            await t.api("/api/publish/prepare", {
              method: "POST",
              bearer: opts.bearer ?? token,
              json: {
                project: "cite-wiki",
                slug,
                title: slug,
                visibility: opts.visibility,
                files: all.map(({ path, sha256: h, size, type }) => ({ path, sha256: h, size, type })),
              },
            })
          ).json(),
        );
        for (const upload of prep.missing) {
          const item = all.find((f) => f.sha256 === upload.sha256);
          if (!item) throw new Error("missing upload item");
          expect([200, 412]).toContain(
            (await fetch(upload.url, { method: "PUT", headers: upload.headers, body: item.body })).status,
          );
        }
        const article = articleRecords(built, {
          id: "doc",
          title: slug,
          group: null,
          position: 0,
          htmlHash: all[2]?.sha256,
          theme: null,
        });
        const commit = await t.api("/api/publish/commit", {
          method: "POST",
          bearer: opts.bearer ?? token,
          json: {
            uploadId: prep.uploadId,
            wiki: { role: "page", sources: opts.sources ?? [] },
            files: Object.fromEntries(
              all.map((f) => [f.path, { hash: f.sha256, size: f.size, type: f.type }]),
            ),
            pages: [article.page],
            frames: [],
            blocks: article.blocks,
          },
        });
        expect(commit.status).toBe(200);
        return prep.artifactId;
      };

      // Initially 0 citations
      const initial = WikiSpace.parse(await (await t.api("/api/wikis/cite-wiki", { cookie })).json());
      expect(initial.sources.find((s) => s.slug === src.slug)?.citedBy).toBe(0);

      // Two org pages, one private page, one archived page citing the source
      await publishPage("page-a", { sources: [src.slug] });
      await publishPage("page-b", { sources: [src.slug] });
      await publishPage("private-page", { sources: [src.slug], visibility: "me" });
      const archivedId = await publishPage("archived-page", { sources: [src.slug] });
      expect((await t.api(`/api/artifacts/${archivedId}/archive`, { method: "POST", cookie })).status).toBe(
        200,
      );

      // Owner sees 3 non-archived citing pages (page-a, page-b, private-page); archived is excluded
      const ownerSpace = WikiSpace.parse(await (await t.api("/api/wikis/cite-wiki", { cookie })).json());
      const ownerSrc = ownerSpace.sources.find((s) => s.slug === src.slug);
      expect(ownerSrc?.citedBy).toBe(3);
      // Regular pages never carry a source job and have citedBy 0
      for (const p of ownerSpace.pages) {
        expect(p.job).toBeNull();
        expect(p.citedBy).toBe(0);
      }

      // Member who can't see private-page sees citedBy === 2 (no hidden-page leak)
      const otherSpace = WikiSpace.parse(
        await (await t.api("/api/wikis/cite-wiki", { bearer: other.token })).json(),
      );
      expect(otherSpace.sources.find((s) => s.slug === src.slug)?.citedBy).toBe(2);

      // Real jobsOn: WikiPage.job shows waiting when no machine is connected, with mine per viewer
      expect(ownerSrc?.job).toMatchObject({
        id: srcId,
        kind: "source",
        state: "waiting",
        machine: null,
        link: null,
        goal: null,
        run: null,
        by: "Cite Author",
        mine: false,
        error: null,
      });
      const authorSpace = WikiSpace.parse(
        await (await t.api("/api/wikis/cite-wiki", { cookie: citeAuthor.cookie })).json(),
      );
      expect(authorSpace.sources.find((s) => s.slug === src.slug)?.job).toMatchObject({
        id: srcId,
        kind: "source",
        state: "waiting",
        machine: null,
        mine: true,
      });

      // ArtifactLinks.original is null on regular pages and populated on text/file sources
      const [pageA] = await t.server.db
        .select()
        .from(artifacts)
        .where(and(eq(artifacts.orgId, orgId), eq(artifacts.slug, "page-a")));
      if (!pageA) throw new Error("missing pageA");
      const pageLinks = ArtifactLinks.parse(
        await (await t.api(`/api/artifacts/${pageA.id}/links`, { cookie })).json(),
      );
      expect(pageLinks.original).toBeNull();
      const srcLinks = ArtifactLinks.parse(
        await (await t.api(`/api/artifacts/${src.id}/links`, { cookie })).json(),
      );
      expect(srcLinks.original).toEqual({
        name: "original.txt",
        size: Buffer.byteLength("Primary source data"),
        url: `/api/artifacts/${src.id}/r/${sha256("Primary source data")}`,
      });
    });

    test("integrates with real jobsOn, dispatch, connector claim, receipt, heartbeat, and redaction", async () => {
      expect((await createWiki("live-jobs-wiki")).status).toBe(201);
      const runnerInvite = await invite(t, { cookie }, "runner-live@example.com", "member");
      const runner = await acceptInvite(t, runnerInvite, "Runner");
      const runnerCookie = runner.cookie;
      const runnerToken = `art_test_runner_${Bun.randomUUIDv7()}`;
      await t.server.db.insert(tokens).values({
        id: Bun.randomUUIDv7(),
        orgId,
        kind: "cli",
        personId: runner.person.id,
        createdBy: runner.person.id,
        name: "MacBook CLI",
        tokenHash: sha256Hex(runnerToken),
        scopes: [...CLI_SCOPES],
      });
      const bystander = await makePerson(t, orgId, "member");

      // Register an online connector for `runner` and poll with ?jobs=1 so runs_jobs = true
      const envId = "env-macbook-sources";
      const reg = await t.api("/api/connectors", {
        method: "POST",
        bearer: runnerToken,
        json: {
          environmentId: envId,
          label: "MacBook",
          platform: "darwin",
          version: "1.0.0",
          projects: [],
          threads: [],
        },
      });
      expect(reg.status).toBe(200);
      const connector = (await reg.json()) as { id: string };
      const prime = await t.api(`/api/connectors/${connector.id}/deliveries?wait=0&jobs=1`, {
        bearer: runnerToken,
      });
      expect(prime.status).toBe(200);

      // Add an auto-titled link source -> dispatches immediately; SourceAdded.job is "starting" on MacBook
      const linkJobId = Bun.randomUUIDv7();
      const createdRes = await postSource(
        "live-jobs-wiki",
        {
          id: linkJobId,
          kind: "link",
          url: "https://example.com/secret-path/report",
          note: "Secret note never in message",
        },
        { cookie: runnerCookie },
      );
      expect(createdRes.status).toBe(201);
      const added = (await createdRes.json()) as SourceAdded;
      expect(added.slug).toBe(`source-${linkJobId.replace(/-/g, "")}`);
      expect(added.job).toMatchObject({
        id: linkJobId,
        kind: "source",
        state: "starting",
        machine: "MacBook",
        mine: true,
        link: null,
      });

      // WikiPage.job shows machine to asker, hides machine from bystander
      const askerBefore = WikiSpace.parse(
        await (await t.api("/api/wikis/live-jobs-wiki", { cookie: runnerCookie })).json(),
      );
      expect(askerBefore.sources.find((s) => s.slug === added.slug)?.job).toMatchObject({
        id: linkJobId,
        state: "starting",
        machine: "MacBook",
        mine: true,
      });
      const bystanderBefore = WikiSpace.parse(
        await (await t.api("/api/wikis/live-jobs-wiki", { bearer: bystander.token })).json(),
      );
      expect(bystanderBefore.sources.find((s) => s.slug === added.slug)?.job).toMatchObject({
        id: linkJobId,
        state: "starting",
        machine: null,
        link: null,
        mine: false,
      });

      // Connector claims the job -> an auto-titled source's session has the wiki's name and leaks no URL/note
      const poll = await t.api(`/api/connectors/${connector.id}/deliveries?wait=0&jobs=1`, {
        bearer: runnerToken,
      });
      expect(poll.status).toBe(200);
      const jobs = (await poll.json()) as {
        id: string;
        kind: string;
        claim: string;
        message: string;
        start?: { title: string };
      }[];
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.id).toBe(linkJobId);
      expect(jobs[0]?.kind).toBe("source");
      expect(jobs[0]?.start?.title).toBe("Sources for live-jobs-wiki");
      expect(jobs[0]?.message).toContain("open its origin");
      expect(jobs[0]?.message).not.toContain("secret-path");
      expect(jobs[0]?.message).not.toContain("Secret note");

      // Connector posts receipt -> WikiPage.job becomes "working", link visible only to asker
      const threadId = "mcp:thread-source-1";
      const receipt = await t.api(`/api/connectors/${connector.id}/deliveries/${linkJobId}`, {
        method: "POST",
        bearer: runnerToken,
        json: {
          outcome: "sent",
          claim: jobs[0]?.claim,
          target: { environmentId: envId, threadId },
          delivery: "started",
          routedBy: "start",
        },
      });
      expect(receipt.status).toBe(200);

      const askerWorking = WikiSpace.parse(
        await (await t.api("/api/wikis/live-jobs-wiki", { cookie: runnerCookie })).json(),
      );
      const workingJob = askerWorking.sources.find((s) => s.slug === added.slug)?.job;
      expect(workingJob?.state).toBe("working");
      expect(workingJob?.machine).toBe("MacBook");
      expect(workingJob?.link).toContain(encodeURIComponent(threadId));

      const bystanderWorking = WikiSpace.parse(
        await (await t.api("/api/wikis/live-jobs-wiki", { bearer: bystander.token })).json(),
      );
      expect(bystanderWorking.sources.find((s) => s.slug === added.slug)?.job).toMatchObject({
        state: "working",
        machine: null,
        link: null,
        mine: false,
      });

      // Heartbeat after 2 minutes reporting thread completed -> WikiPage.job becomes "done"
      t.clock.advance(3 * 60_000);
      const hb = await t.api("/api/connectors", {
        method: "POST",
        bearer: runnerToken,
        json: {
          environmentId: envId,
          label: "MacBook",
          platform: "darwin",
          version: "1.0.0",
          projects: [],
          threads: [
            {
              threadId,
              projectId: "proj-artifacts",
              title: "Source",
              settled: true,
              status: "completed",
              updatedAt: t.clock.now().toISOString(),
            },
          ],
        },
      });
      expect(hb.status).toBe(200);

      const askerDone = WikiSpace.parse(
        await (await t.api("/api/wikis/live-jobs-wiki", { cookie: runnerCookie })).json(),
      );
      expect(askerDone.sources.find((s) => s.slug === added.slug)?.job?.state).toBe("done");
    });
  });
});
