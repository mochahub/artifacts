import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PROTOTYPE_COVER } from "@artifacts/schema";
import { eq } from "drizzle-orm";
import { pages, versions } from "../../src/db/schema.ts";
import { blobKey } from "../../src/layout.ts";
import { NamedFiles } from "../../src/library/named-files.ts";
import { claim, OWNER, signIn, solidImage, startTestServer, type TestServer } from "../helpers.ts";
import { file, hash, makePerson, published } from "../publish-helper.ts";

/** `/r/:hash`, which a canvas asks once for each of its pictures. */
describe("pictures", () => {
  let t: TestServer;
  let token: string;
  let cookie: string;
  let orgId: string;
  const queries: string[] = [];
  const read = (id: string, name: string, bearer = token) =>
    t.api(`/api/artifacts/${id}/r/${name}?via=app`, { bearer, redirect: "manual" });
  const picture = (n: number) => file(`picture-${n}.webp`, `picture ${n}`, "image/webp");
  /** The commands sent to the bucket while `work` runs. */
  const bucketCalls = async (work: () => Promise<unknown>) => {
    const { s3 } = t.server.bucket as unknown as { s3: { send(command: object): Promise<unknown> } };
    const sent: string[] = [];
    const send = s3.send.bind(s3);
    s3.send = (command) => {
      sent.push(command.constructor.name);
      return send(command);
    };
    await work();
    Reflect.deleteProperty(s3, "send");
    return sent;
  };

  beforeAll(async () => {
    t = await startTestServer({}, { onQuery: (query) => queries.push(query) });
    ({ token, orgId } = await claim(t));
    cookie = await signIn(t, OWNER.email, OWNER.password);
  });
  afterAll(() => t.stop());

  test("a page's pictures read what its version names once, and each takes one call to the bucket", async () => {
    const extra = [picture(1), picture(2), picture(3)];
    const { id, renderHash } = await published(t, token, { slug: "many", extra });
    const names = [renderHash, ...extra.map((one) => one.sha256)];
    queries.length = 0;
    const calls = await bucketCalls(async () => {
      const all = await Promise.all(names.map((name) => read(id, name)));
      expect(all.map((response) => response.status)).toEqual([200, 200, 200, 200]);
      expect(await all[1]?.text()).toBe("picture 1");
      expect(all[1]?.headers.get("content-type")).toBe("image/webp");
    });
    expect(calls).toEqual(names.map(() => "GetObjectCommand"));
    expect(queries.filter((query) => query.includes("jsonb_path"))).toHaveLength(1);
  });

  test("who may see it is asked for every picture", async () => {
    const { id, renderHash } = await published(t, token, { slug: "asked" });
    const member = await makePerson(t, orgId, "member");
    expect((await read(id, renderHash, member.token)).status).toBe(200);
    const made = await t.api(`/api/artifacts/${id}`, { method: "PATCH", cookie, json: { visibility: "me" } });
    expect(made.status).toBe(200);
    expect((await read(id, renderHash, member.token)).status).toBe(404);
    expect((await read(id, renderHash)).status).toBe(200);
  });

  test("a removed version's pictures, a replaced cover and another artifact's file aren't given out", async () => {
    const first = await published(t, token, { slug: "gone", frameHash: hash("first") });
    const second = await published(t, token, { slug: "gone", frameHash: hash("second") });
    const { id } = first;
    expect(first.renderHash).not.toBe(second.renderHash);
    // Asked for while version 1 was the latest, by an open page, and again now that it isn't.
    for (const name of [first.renderHash, second.renderHash]) expect((await read(id, name)).status).toBe(200);
    const removed = await t.api(`/api/artifacts/${id}/versions/1/delete`, {
      method: "POST",
      cookie,
      json: {},
    });
    expect(removed.status).toBe(200);
    expect((await read(id, first.renderHash)).status).toBe(404);
    expect((await read(id, second.renderHash)).status).toBe(200);

    const other = await published(t, token, { slug: "other", extra: [picture(9)] });
    expect((await read(id, picture(9).sha256)).status).toBe(404);
    expect((await read(other.id, picture(9).sha256)).status).toBe(200);

    const [version] = await t.server.db.select().from(versions).where(eq(versions.artifactId, other.id));
    await t.server.db
      .update(pages)
      .set({ kind: "prototype", meta: { livePath: "index.html" } })
      .where(eq(pages.versionId, version?.id as string));
    const { width, height } = PROTOTYPE_COVER;
    const put = async (colour: string) => {
      const body = await solidImage(width, height, colour);
      const answer = await t.api(`/api/artifacts/${other.id}/v/1/cover/plan`, {
        method: "PUT",
        bearer: token,
        body: new Uint8Array(body),
      });
      expect(answer.status).toBe(200);
      return ((await answer.json()) as { hash: string }).hash;
    };
    const old = await put("#223344");
    expect((await read(other.id, old)).status).toBe(200);
    const now = await put("#554433");
    expect((await read(other.id, old)).status).toBe(404);
    expect((await read(other.id, now)).status).toBe(200);
  });

  test("only a picture comes through the app; anything else, or a missing file, is a link", async () => {
    const { id } = await published(t, token, { slug: "page", extra: [picture(4)] });
    const [row] = await t.server.db.select().from(versions).where(eq(versions.artifactId, id));
    const html = row?.files["index.html"]?.hash as string;
    expect((await read(id, html)).status).toBe(302);
    await t.server.bucket.delete(blobKey(picture(4).sha256));
    expect((await read(id, picture(4).sha256)).status).toBe(302);
  });

  test("what is remembered is bounded, and the oldest goes first", async () => {
    const a = await published(t, token, { slug: "a", frameHash: hash("a") });
    const b = await published(t, token, { slug: "b", frameHash: hash("b") });
    // Each names three files: a page, an article and a picture.
    const named = new NamedFiles(t.server.db, 4);
    const reads = async (of: typeof a) => {
      queries.length = 0;
      expect(await named.has({ id: of.id, latestVersion: 1 }, of.renderHash)).toBe(true);
      return queries.length;
    };
    expect([await reads(a), await reads(a), await reads(b), await reads(b), await reads(a)]).toEqual([
      1, 0, 1, 0, 1,
    ]);
  });
});
