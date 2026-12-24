import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  Artifact,
  Home,
  PageCover,
  type PageRecord,
  PROTOTYPE_COVER,
  PublishCommit,
  PublishPrepared,
} from "@artifacts/schema";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { lockArtifact, lockBlobs } from "../src/db/locks.ts";
import { blobs, pages } from "../src/db/schema.ts";
import { collectGarbage } from "../src/jobs/index.ts";
import { blobKey } from "../src/layout.ts";
import { backfillArticleCovers } from "../src/library/covers.ts";
import { knownBlobs, putBlob } from "../src/publish/blobs.ts";
import { claim, lockWaiters, OWNER, signIn, startTestServer, type TestServer } from "./helpers.ts";
import { makePerson } from "./publish-helper.ts";

let t: TestServer;
let owner: Awaited<ReturnType<typeof claim>>;
beforeAll(async () => {
  t = await startTestServer();
  owner = await claim(t);
});
afterAll(() => t?.stop());

const image = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 3, background } })
    .webp()
    .toBuffer();

function file(path: string, body: Buffer | string, type = "text/html") {
  const sha256 = createHash("sha256").update(body).digest("hex");
  return { path, body: Buffer.from(body), sha256, size: Buffer.byteLength(body), type };
}

const page = (kind: PageRecord["kind"], meta: PageRecord["meta"], position = 0): PageRecord => ({
  key: `${kind}-${position}`,
  kind,
  title: null,
  group: null,
  position,
  meta,
});

async function publish(slug: string, records: PageRecord[], files: ReturnType<typeof file>[]) {
  const bearer = owner.token;
  const prep = await t.api("/api/publish/prepare", {
    method: "POST",
    bearer,
    json: {
      project: "covers",
      slug,
      title: slug,
      visibility: "me",
      files: files.map(({ body: _, ...metadata }) => metadata),
    },
  });
  if (!prep.ok) throw new Error(await prep.text());
  const plan = PublishPrepared.parse(await prep.json());
  for (const { sha256, url, headers } of plan.missing) {
    const upload = await fetch(url, {
      method: "PUT",
      headers,
      body: files.find((entry) => entry.sha256 === sha256)?.body,
    });
    if (!upload.ok) throw new Error(await upload.text());
  }
  return t.api("/api/publish/commit", {
    method: "POST",
    bearer,
    json: {
      uploadId: plan.uploadId,
      summary: "The short description.",
      files: Object.fromEntries(
        files
          .filter(({ path }) => !path.startsWith("__renders/"))
          .map(({ path, sha256, size, type }) => [path, { hash: sha256, size, type }]),
      ),
      pages: records,
      frames: [],
      blocks: [],
    },
  });
}

const detail = async (slug: string) =>
  Artifact.parse(
    await (await t.api(`/api/artifacts/by-slug/covers/${slug}`, { bearer: owner.token })).json(),
  );

test("Home selects the first article image from the first page with a cover, including backfilled versions", async () => {
  const first = file("first.webp", await image(1200, 600, "#456789"), "image/webp");
  const second = file("second.webp", await image(800, 800, "#984321"), "image/webp");
  const text = file("intro.html", "<p>Introduction</p>");
  const visuals = file(
    "visuals.html",
    `<figure><img src="artifacts:blob/${first.sha256}"></figure><img src="artifacts:blob/${second.sha256}">`,
  );
  const committed = await publish(
    "article",
    [page("article", { htmlHash: text.sha256 }), page("article", { htmlHash: visuals.sha256 }, 1)],
    [text, visuals, first, second],
  );
  expect(committed.status, await committed.text()).toBe(200);

  const card = await detail("article");
  if (!("renderHash" in card.cover)) throw new Error("No cover");
  expect(card.cover).toMatchObject({ w: 640, h: 320 });
  expect(card.cover.renderHash).not.toBe(first.sha256);
  const url = `/api/artifacts/${card.id}/r/${card.cover.renderHash}`;
  const cookie = await signIn(t, OWNER.email, OWNER.password);
  const protectedFile = await t.api(`${url}?via=app`, { cookie, redirect: "manual" });
  expect(protectedFile.status, await protectedFile.clone().text()).toBe(200);
  expect(protectedFile.headers.get("Content-Type")).toBe("image/webp");
  expect(await sharp(Buffer.from(await protectedFile.arrayBuffer())).metadata()).toMatchObject({
    width: 640,
    height: 320,
  });

  // Model a version written before covers existed.
  await t.server.db
    .update(pages)
    .set({ meta: sql`${pages.meta} - 'cover'` })
    .where(eq(pages.pageKey, "article-1"));
  expect((await detail("article")).cover).toEqual({ title: "article", summary: "The short description." });
  await backfillArticleCovers(t.server.deps);
  const home = Home.parse(await (await t.api("/api/home", { bearer: owner.token })).json());
  expect(home.waiting.find((item) => item.id === card.id)?.cover).toEqual(card.cover);
  expect(home.frontPage?.find((item) => item.id === card.id)).toMatchObject({
    cover: { renderHash: card.cover.renderHash },
    summary: "The short description.",
  });

  const other = await makePerson(t, owner.orgId, "member");
  expect((await t.api(url, { bearer: other.token, redirect: "manual" })).status).toBe(404);
  expect((await t.api(url, { redirect: "manual" })).status).toBe(401);
});

test("tiny or unreadable first images fall back to the text cover and backfill records null", async () => {
  for (const [slug, body] of [
    ["badge", await image(24, 24, "#223344")],
    ["empty", Buffer.alloc(0)],
  ] as const) {
    const picture = file(`${slug}.webp`, body, "image/webp");
    const html = file(`${slug}.html`, `<img src="artifacts:blob/${picture.sha256}"><p>Text</p>`);
    const committed = await publish(slug, [page("article", { htmlHash: html.sha256 })], [html, picture]);
    expect(committed.status, await committed.text()).toBe(200);
    expect((await detail(slug)).cover).toEqual({ title: slug, summary: "The short description." });

    // Model a version written before covers existed, then check the backfill settles it.
    const byHtml = sql`${pages.meta}->>'htmlHash' = ${html.sha256}`;
    await t.server.db
      .update(pages)
      .set({ meta: sql`${pages.meta} - 'cover'` })
      .where(byHtml);
    await backfillArticleCovers(t.server.deps);
    const [row] = await t.server.db.select({ meta: pages.meta }).from(pages).where(byHtml);
    expect(row?.meta).toHaveProperty("cover", null);
  }
});

test("prototype covers are additive and replaceable in place by a publisher", async () => {
  const { width, height } = PROTOTYPE_COVER;
  const live = file("index.html", "<p>Hello</p>");
  const preview = file("__renders/cover.webp", await image(width, height, "#173830"), "image/webp");
  const cover = { hash: preview.sha256, width, height };
  const legacy = page("prototype", { livePath: live.path });
  const withCover = page("prototype", { livePath: live.path, cover });
  expect(PageCover.parse(cover)).toEqual(cover);
  const minimal = { uploadId: "old", files: {}, frames: [], blocks: [] };
  expect(PublishCommit.parse({ ...minimal, pages: [legacy] }).pages[0]?.meta.cover).toBeUndefined();
  expect(PublishCommit.parse({ ...minimal, pages: [withCover] }).pages[0]?.meta.cover).toEqual(cover);

  const first = await publish("prototype", [withCover], [live, preview]);
  expect(first.status, await first.text()).toBe(200);
  const published = await detail("prototype");
  expect(published.cover).toEqual({ renderHash: preview.sha256, w: width, h: height });
  const url = `/api/artifacts/${published.id}/r/${preview.sha256}`;
  expect((await t.api(url, { bearer: owner.token, redirect: "manual" })).status).toBe(302);

  const oldClient = await publish("prototype", [legacy], [live]);
  expect(oldClient.status, await oldClient.text()).toBe(200);
  expect((await detail("prototype")).cover).toEqual({
    title: "prototype",
    summary: "The short description.",
  });

  const changed = await image(width, height, "#304957");
  const route = `/api/artifacts/${published.id}/v/2/cover/${legacy.key}`;
  const put = (bearer: string, body: Buffer, path = route) =>
    t.api(path, { method: "PUT", bearer, body, headers: { "Content-Type": "image/webp" } });
  const other = await makePerson(t, owner.orgId, "member");
  expect((await put(other.token, changed)).status).toBe(404);
  expect((await put(owner.token, Buffer.from("bad"))).status).toBe(400);
  expect((await put(owner.token, changed, route.replace("/v/2/", "/v/3/"))).status).toBe(404);
  const refreshed = await put(owner.token, changed);
  expect(refreshed.status, await refreshed.clone().text()).toBe(200);
  const result = PageCover.parse(await refreshed.json());
  const after = await detail("prototype");
  expect(after.latestVersion).toBe(2);
  expect(after.cover).toEqual({ renderHash: result.hash, w: width, h: height });
});

const holds = async (hash: string) =>
  (await t.server.bucket.head(blobKey(hash))) !== null &&
  (await knownBlobs(t.server.deps, owner.orgId, [hash])).has(hash);

test("a cover sent while clean-up runs is still there when the page names it", async () => {
  const { width, height } = PROTOTYPE_COVER;
  const live = file("index.html", "<p>Swept</p>");
  const legacy = page("prototype", { livePath: live.path });
  expect((await publish("swept", [legacy], [live])).status).toBe(200);
  const { id } = await detail("swept");
  // Stored long ago, by a version that is gone.
  const cover = await image(width, height, "#887766");
  const hash = await putBlob(t.server.deps, owner.orgId, new Uint8Array(cover), "image/webp");
  t.clock.advance(25 * 3600_000);

  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const locked = Promise.withResolvers<void>();
  const publishing = t.server.db.transaction(async (tx) => {
    await lockArtifact(tx, id, "content");
    locked.resolve();
    await released;
  });
  await locked.promise;
  const sent = t.api(`/api/artifacts/${id}/v/1/cover/${legacy.key}`, {
    method: "PUT",
    bearer: owner.token,
    body: new Uint8Array(cover),
  });
  await lockWaiters(t);
  await collectGarbage(t.server.deps);
  expect(await holds(hash)).toBe(false);
  release();
  await publishing;
  expect((await sent).status).toBe(200);
  expect((await detail("swept")).cover).toMatchObject({ renderHash: hash });
  expect(await holds(hash)).toBe(true);
});

test("the backfill never names a cover that clean-up took, and makes it again next time", async () => {
  const picture = file("old.webp", await image(900, 900, "#665544"), "image/webp");
  const html = file("old.html", `<img src="artifacts:blob/${picture.sha256}">`);
  const committed = await publish("filled", [page("article", { htmlHash: html.sha256 })], [html, picture]);
  expect(committed.status).toBe(200);
  const { cover } = await detail("filled");
  if (!("renderHash" in cover)) throw new Error("No cover");
  const hash = cover.renderHash;
  const byHtml = sql`${pages.meta}->>'htmlHash' = ${html.sha256}`;
  const named = async () => {
    const [row] = await t.server.db.select({ meta: pages.meta }).from(pages).where(byHtml);
    return row?.meta.cover?.hash;
  };
  await t.server.db
    .update(pages)
    .set({ meta: sql`${pages.meta} - 'cover'` })
    .where(byHtml);

  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const locked = Promise.withResolvers<void>();
  const cleaning = t.server.db.transaction(async (tx) => {
    await lockBlobs(tx, "exclusive");
    locked.resolve();
    await released;
    await tx.delete(blobs).where(eq(blobs.hash, hash));
    await t.server.bucket.delete(blobKey(hash));
  });
  await locked.promise;
  const filling = backfillArticleCovers(t.server.deps);
  await lockWaiters(t, 1, async () => (await named()) !== undefined);
  release();
  await cleaning;
  await filling;
  expect(await named()).toBeUndefined();

  await backfillArticleCovers(t.server.deps);
  expect(await named()).toBe(hash);
  expect(await holds(hash)).toBe(true);
});
