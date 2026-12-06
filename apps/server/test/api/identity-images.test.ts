import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  DAY_MS,
  HOUR_MS,
  type ImageChange,
  type Me,
  type Meta,
  type Profile,
  type Thread,
} from "@artifacts/schema";
import sharp from "sharp";
import {
  acceptInvite,
  claim,
  code,
  invite,
  joinAsGuest,
  json,
  OWNER,
  signIn,
  startTestServer,
  type TestServer,
} from "../helpers.ts";
import { published } from "../publish-helper.ts";

const makeImage = (format: "png" | "jpeg" | "webp", width = 80, height = 80) =>
  sharp({ create: { width, height, channels: 3, background: "#744433" } })
    .toFormat(format)
    .toBuffer();

describe("logos and profile pictures", () => {
  let t: TestServer;
  let owner: Awaited<ReturnType<typeof claim>>;
  let ownerSession: string;
  let member: Awaited<ReturnType<typeof acceptInvite>>;
  let png: Buffer;
  const logo = "/api/brand/logo";
  const picture = "/api/profile/picture";
  const upload = (path: string, bytes: Buffer, cookie?: string, type = "application/octet-stream") =>
    t.api(path, { method: "PUT", body: bytes, cookie, headers: { "Content-Type": type } });

  beforeAll(async () => {
    t = await startTestServer();
    owner = await claim(t);
    ownerSession = await signIn(t, OWNER.email, OWNER.password);
    member = await acceptInvite(t, await invite(t, { cookie: ownerSession }, "picture@example.com"));
    png = await makeImage("png");
  });
  afterAll(() => t?.stop());

  test("rejects SVG, corrupt images, oversized bodies and small images", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>');
    expect(await code(await upload(logo, svg, ownerSession, "image/png"))).toBe("invalid");
    expect(await code(await upload(logo, png.subarray(0, 24), ownerSession))).toBe("invalid");
    expect(await code(await upload(logo, Buffer.alloc(1024 * 1024 + 1), ownerSession))).toBe("too_large");
    expect(await code(await upload(logo, await makeImage("webp", 63, 63), ownerSession))).toBe("invalid");
    expect(await code(await upload(logo, await makeImage("jpeg", 90, 80), ownerSession))).toBe("invalid");
    expect((await json<Meta>(await t.api("/api/meta"))).logoUrl).toBeUndefined();
  });

  test("accepts the three raster formats, serves WebP safely and replaces versioned URLs", async () => {
    const urls: string[] = [];
    for (const format of ["png", "jpeg", "webp"] as const) {
      const response = await upload(logo, await makeImage(format), ownerSession, "text/plain");
      expect(response.status).toBe(200);
      const { url } = await json<ImageChange>(response);
      expect(url).toMatch(/^\/api\/images\/[\da-f-]+\.webp$/);
      if (!url) throw new Error("The logo had no URL.");
      urls.push(url);
      expect((await json<Meta>(await t.api("/api/meta"))).logoUrl).toBe(url);
      const image = await t.api(url);
      expect(image.status).toBe(200);
      expect(image.headers.get("content-type")).toBe("image/webp");
      expect(image.headers.get("x-content-type-options")).toBe("nosniff");
      expect(image.headers.get("content-security-policy")).toContain("sandbox");
      expect(image.headers.get("cache-control")).toBe("private, no-cache");
      expect(await sharp(Buffer.from(await image.arrayBuffer())).metadata()).toMatchObject({
        width: 80,
        height: 80,
        format: "webp",
      });
    }
    expect(new Set(urls).size).toBe(3);
    t.clock.advance(DAY_MS + 1000);
    const signedInImage = await t.api(urls[2] as string, { cookie: ownerSession });
    expect(signedInImage.status).toBe(200);
    expect(signedInImage.headers.get("set-cookie")).toBeNull();
    expect((await t.api(urls[0] as string)).status).toBe(404);
    expect(await json(await t.api(logo, { method: "DELETE", cookie: ownerSession }))).toEqual({ url: null });
    expect((await t.api(urls[2] as string)).status).toBe(404);
  });

  test("only admins change the logo, and members only change their own picture", async () => {
    expect((await upload(logo, png, member.cookie)).status).toBe(403);
    expect((await t.api(logo, { method: "DELETE", cookie: member.cookie })).status).toBe(403);
    expect((await upload(picture, png)).status).toBe(401);
    expect((await t.api(picture, { method: "PUT", body: png, bearer: owner.token })).status).toBe(403);
    expect((await upload(`/api/people/${owner.person.id}/picture`, png, member.cookie)).status).toBe(404);
    const { url } = await json<ImageChange>(
      await upload(`${picture}?personId=${owner.person.id}`, await makeImage("jpeg", 120, 80), member.cookie),
    );
    expect(url).toBeTruthy();
    expect(await json<Profile>(await t.api("/api/profile", { cookie: member.cookie }))).toMatchObject({
      email: member.person.email,
      pictureUrl: url,
    });
    expect(
      (await json<Me>(await t.api("/api/me", { cookie: ownerSession }))).person.pictureUrl,
    ).toBeUndefined();
    if (!url) throw new Error("The member picture had no URL.");
    const image = await t.api(url);
    expect(image.headers.get("cache-control")).toBe("private, no-cache");
    const etag = image.headers.get("etag");
    if (!etag) throw new Error("The image had no ETag.");
    const headers = { "If-None-Match": `W/${etag}` };
    expect((await t.api(url, { headers })).status).toBe(304);
    expect(await json(await t.api(picture, { method: "DELETE", cookie: member.cookie }))).toEqual({
      url: null,
    });
    expect((await t.api(url, { headers })).status).toBe(404);
  });

  test("guests update their own profile and existing comments use the current picture", async () => {
    const { id } = await published(t, owner.token, { visibility: "me" });
    const { url } = await json<{ url: string }>(
      await t.api(`/api/artifacts/${id}/links`, {
        method: "POST",
        bearer: owner.token,
        json: { permission: "comment" },
      }),
    );
    const guest = await joinAsGuest(t, url, "Guest reader");
    const other = await joinAsGuest(t, url, "Another guest");
    const endpoint = `/api/artifacts/${id}/threads`;
    const comment = await t.api(endpoint, {
      method: "POST",
      cookie: guest,
      json: { pageKey: "plan", anchor: null, body: "From a guest", version: 1 },
    });
    expect(comment.status).toBe(200);
    expect((await json<Thread>(comment)).author.pictureUrl).toBeUndefined();
    const { url: pictureUrl } = await json<ImageChange>(await upload(picture, png, guest));
    if (!pictureUrl) throw new Error("The guest picture had no URL.");
    expect(await json<Profile>(await t.api("/api/profile", { cookie: guest }))).toEqual({
      name: "Guest reader",
      email: null,
      pictureUrl,
    });
    expect((await json<Profile>(await t.api("/api/profile", { cookie: other }))).pictureUrl).toBeUndefined();
    const [thread] = await json<Thread[]>(await t.api(endpoint, { cookie: ownerSession }));
    expect(thread?.author.pictureUrl).toBe(pictureUrl);
    expect(thread?.comments[0]?.author.pictureUrl).toBe(pictureUrl);
  });

  test("a guest needs a live share to a non-deleted artifact to update their profile", async () => {
    const { id } = await published(t, owner.token, { slug: "guest-profile-access", visibility: "me" });
    const { url } = await json<{ url: string }>(
      await t.api(`/api/artifacts/${id}/links`, {
        method: "POST",
        bearer: owner.token,
        json: { permission: "view" },
      }),
    );
    const cookie = await joinAsGuest(t, url, "Guest with one link");
    expect((await upload(picture, png, cookie)).status).toBe(200);
    expect(
      (await t.api(`/api/artifacts/${id}/delete`, { method: "POST", cookie: ownerSession })).status,
    ).toBe(200);
    expect((await upload(picture, png, cookie)).status).toBe(403);
    expect((await t.api(picture, { method: "DELETE", cookie })).status).toBe(403);
  });

  test("limits repeated uploads per caller", async () => {
    t.clock.advance(HOUR_MS);
    for (let attempt = 0; attempt < 10; attempt++) {
      expect((await upload(logo, Buffer.from("bad"), ownerSession)).status).toBe(400);
    }
    expect((await upload(logo, png, ownerSession)).status).toBe(429);
    expect((await upload(picture, png, member.cookie)).status).toBe(200);
  });
});
