import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { ShareLinkState } from "@artifacts/schema";
import { and, eq, sql } from "drizzle-orm";
import { RECHECK_MS } from "../../src/content/app.ts";
import { shareLinks } from "../../src/db/schema.ts";
import { SEALED_LINK } from "../fixtures/sealed-link.ts";
import {
  acceptInvite,
  claim,
  code,
  contentFor,
  cookieOf,
  inviteSecret,
  json,
  OWNER,
  signIn,
  startTestServer,
  type TestServer,
} from "../helpers.ts";
import { makeAccount, makePerson, publish, published } from "../publish-helper.ts";

describe("sharing", () => {
  let t: TestServer;
  let token: string;
  let owner: string;
  let id: string;
  let orgId: string;
  let other: string;

  const access = (json: unknown, bearer = token) =>
    t.api(`/api/artifacts/${id}/access`, { method: "POST", bearer, json });
  const link = async (permission: "view" | "comment", expiresIn?: "1d" | "7d" | "30d") => {
    const response = await t.api(`/api/artifacts/${id}/links`, {
      method: "POST",
      bearer: token,
      json: { permission, expiresIn },
    });
    return (await response.json()) as { url: string; link: { id: string } };
  };
  const secretOf = (url: string | null) => url?.split("/s/")[1] as string;
  const guestOn = async (url: string, name = "Riley", cookie?: string) => {
    const response = await t.api(`/api/s/${secretOf(url)}/guest`, { method: "POST", json: { name }, cookie });
    expect(response.status).toBe(200);
    return cookieOf(response);
  };

  beforeAll(async () => {
    t = await startTestServer();
    const made = await claim(t);
    token = made.token;
    orgId = made.orgId;
    owner = await signIn(t, OWNER.email, OWNER.password);
    id = (await published(t, token, { visibility: "me" })).id;
    other = (await published(t, token, { slug: "other" })).id;
  });
  afterAll(() => t.stop());

  test("visibility: a member can't see a private artifact until it's org-wide", async () => {
    const member = (await makePerson(t, orgId, "member")).token;
    expect((await t.api(`/api/artifacts/${id}`, { bearer: member })).status).toBe(404);
    expect(
      (await t.api(`/api/artifacts/${id}`, { method: "PATCH", bearer: member, json: { visibility: "org" } }))
        .status,
    ).toBe(404);
    expect(
      (await t.api(`/api/artifacts/${id}`, { method: "PATCH", bearer: token, json: { visibility: "org" } }))
        .status,
    ).toBe(200);
    expect((await t.api(`/api/artifacts/${id}`, { bearer: member })).status).toBe(200);
    expect(
      (await t.api(`/api/artifacts/${id}`, { method: "PATCH", bearer: member, json: { visibility: "me" } }))
        .status,
    ).toBe(403);
    await t.api(`/api/artifacts/${id}`, { method: "PATCH", bearer: token, json: { visibility: "me" } });
    expect((await t.api(`/api/artifacts/${id}`, { bearer: member })).status).toBe(404);
  });

  test("adding a member gives access at once, and removing takes it away", async () => {
    const person = await makePerson(t, orgId, "member");
    const added = await access({ email: person.email, permission: "comment" });
    expect(added.status).toBe(200);
    const list = (await (await t.api(`/api/artifacts/${id}/access`, { bearer: token })).json()) as {
      people: { id: string }[];
    };
    expect(list.people.map((p) => p.id)).toContain(person.id);
    expect((await t.api(`/api/artifacts/${id}`, { bearer: person.token })).status).toBe(200);
    expect(
      (await t.api(`/api/artifacts/${id}/access/${person.id}`, { method: "DELETE", bearer: token })).status,
    ).toBe(200);
    expect((await t.api(`/api/artifacts/${id}`, { bearer: person.token })).status).toBe(404);
    expect(
      (await t.api(`/api/artifacts/${id}/access/${person.id}`, { method: "DELETE", bearer: token })).status,
    ).toBe(404);
  });

  test("publish goes only to members, and lets them publish", async () => {
    const member = await makePerson(t, orgId, "member");
    expect(await code(await access({ email: "stranger@example.com", permission: "publish" }))).toBe(
      "invalid",
    );
    expect((await publish(t, member.token)).status).toBe(409);
    expect((await access({ email: member.email, permission: "publish" })).status).toBe(200);
    expect((await publish(t, member.token)).status).toBe(200);
    const reviewer = await makePerson(t, orgId, "reviewer");
    expect(await code(await access({ email: reviewer.email, permission: "publish" }))).toBe("invalid");
  });

  test("only the publisher or an admin shares", async () => {
    const { email, token: member } = await makePerson(t, orgId, "member");
    expect((await access({ email, permission: "comment" })).status).toBe(200);
    expect((await access({ email: "x@example.com", permission: "view" }, member)).status).toBe(403);
    expect(
      (
        await t.api(`/api/artifacts/${id}/links`, {
          method: "POST",
          bearer: member,
          json: { permission: "view" },
        })
      ).status,
    ).toBe(403);
    expect((await t.api(`/api/artifacts/${id}/access`, { bearer: member })).status).toBe(403);
  });

  test("an outside person joins by invite and sees only what's shared", async () => {
    const { url } = (await (await access({ email: "out@example.com", permission: "comment" })).json()) as {
      url: string;
    };
    const secret = inviteSecret(url);
    expect(await (await t.api(`/api/invites/${secret}`)).json()).toMatchObject({
      role: "outside",
      artifact: { title: "Roadmap" },
    });
    const { cookie } = await acceptInvite(t, url, "Out");
    expect((await t.api(`/api/artifacts/${id}`, { cookie })).status).toBe(200);
    expect((await t.api(`/api/artifacts/${other}`, { cookie })).status).toBe(404);
    const made = await t.api(`/api/artifacts/${id}/threads`, {
      method: "POST",
      cookie,
      json: { pageKey: "plan", anchor: null, body: "Hi", version: 1 },
    });
    expect(made.status).toBe(200);
    expect((await t.api("/api/people?kind=outside", { bearer: token })).status).toBe(200);
    const list = (await (await t.api("/api/people?kind=outside", { bearer: token })).json()) as {
      people: { shares: unknown[] }[];
    };
    expect(list.people[0]?.shares).toHaveLength(1);
    const shares = (await (await t.api("/api/shares", { cookie: owner })).json()) as {
      people: { email: string }[];
    };
    expect(shares.people.map((p) => p.email)).toContain("out@example.com");
  });

  describe("access a token granted can comment but not decide or resolve (04)", () => {
    const invitedBy = async (auth: { bearer?: string; cookie?: string }, email: string) => {
      const response = await t.api(`/api/artifacts/${id}/access`, {
        method: "POST",
        json: { email, permission: "comment" },
        ...auth,
      });
      expect(response.status).toBe(200);
      const { url } = await json<{ url: string }>(response);
      return (await acceptInvite(t, url, email.split("@")[0] as string)).cookie;
    };
    const comment = async (cookie: string) => {
      const made = await t.api(`/api/artifacts/${id}/threads`, {
        method: "POST",
        cookie,
        json: { pageKey: "plan", anchor: null, body: "A note", version: 1 },
      });
      expect(made.status).toBe(200);
      return ((await made.json()) as { id: string }).id;
    };
    const decide = (cookie: string) =>
      t.api(`/api/artifacts/${id}/decisions`, {
        method: "POST",
        cookie,
        json: { version: 1, kind: "approved" },
      });
    const resolve = (cookie: string, thread: string) =>
      t.api(`/api/threads/${thread}/resolve`, { method: "POST", cookie });
    const reopen = (cookie: string, thread: string) =>
      t.api(`/api/threads/${thread}/reopen`, { method: "POST", cookie });
    const regrant = (email: string) =>
      t.api(`/api/artifacts/${id}/access`, {
        method: "POST",
        cookie: owner,
        json: { email, permission: "comment" },
      });

    test("a person invited by a token can comment, then a person confirming the access lets them decide", async () => {
      const cookie = await invitedBy({ bearer: token }, "bytoken@example.com");
      const thread = await comment(cookie);
      expect(await code(await decide(cookie))).toBe("forbidden");
      expect(await code(await resolve(cookie, thread))).toBe("forbidden");
      expect(await code(await reopen(cookie, thread))).toBe("forbidden");
      await comment(cookie); // Commenting is unaffected.

      // The Share sheet's path: a person grants the same address again.
      expect((await regrant("bytoken@example.com")).status).toBe(200);
      expect((await resolve(cookie, thread)).status).toBe(200);
      expect((await decide(cookie)).status).toBe(200);
    });

    test("a token running the same grant again doesn't take a person's confirmation away", async () => {
      const cookie = await invitedBy({ bearer: token }, "confirmed@example.com");
      await regrant("confirmed@example.com");
      expect((await decide(cookie)).status).toBe(200);
      const again = { email: "confirmed@example.com", permission: "comment" };
      expect((await access(again)).status).toBe(200);
      expect((await decide(cookie)).status).toBe(200);
      // A token changing the permission is a new, unconfirmed grant.
      await access({ ...again, permission: "view" });
      await access(again);
      expect(await code(await decide(cookie))).toBe("forbidden");
    });

    test("a person invited by a person can decide and resolve", async () => {
      const cookie = await invitedBy({ cookie: owner }, "bypeople@example.com");
      const thread = await comment(cookie);
      expect((await resolve(cookie, thread)).status).toBe(200);
      expect((await decide(cookie)).status).toBe(200);
    });

    test("the artifact reports whether the caller may decide", async () => {
      const cookie = await invitedBy({ bearer: token }, "reports@example.com");
      const permissions = async () =>
        (
          (await (await t.api(`/api/artifacts/${id}`, { cookie })).json()) as {
            permissions: { decide: boolean; comment: boolean };
          }
        ).permissions;
      expect(await permissions()).toMatchObject({ comment: true, decide: false });
      await regrant("reports@example.com");
      expect(await permissions()).toMatchObject({ comment: true, decide: true });
    });
  });

  test("primary link is encrypted and copied back unchanged while settings change", async () => {
    const route = `/api/artifacts/${id}/link`;
    const get = async () => json<ShareLinkState>(await t.api(route, { bearer: token }));
    const legacy = await link("view");
    expect(await get()).toMatchObject({ link: null, legacy: [{ id: legacy.link.id }] });
    const put = (permission: "view" | "comment", expiresIn?: "7d") =>
      t.api(route, { method: "PUT", bearer: token, json: { permission, expiresIn } });
    const [first, concurrent] = await Promise.all([put("view", "7d"), put("view", "7d")]);
    expect(first.status).toBe(200);
    expect(concurrent.status).toBe(200);
    const { link: created } = await json<ShareLinkState>(first);
    if (!created) throw new Error("Expected a primary link");
    expect((await json<ShareLinkState>(concurrent)).link?.url).toBe(created.url);
    const secret = secretOf(created.url);
    const [stored] = await t.server.db
      .select()
      .from(shareLinks)
      .where(and(eq(shareLinks.artifactId, id), eq(shareLinks.primary, true)));
    expect(stored?.tokenEnc).toBeTruthy();
    expect(stored?.tokenEnc).not.toContain(secret);
    expect(stored?.tokenHash).not.toBe(secret);
    expect((await get()).link).toEqual(created);
    expect((await json<ShareLinkState>(await put("comment"))).link).toEqual({
      ...created,
      permission: "comment",
    });

    const reset = await t.api(`${route}/reset`, { method: "POST", bearer: token });
    expect(reset.status).toBe(200);
    const { link: replacement } = await json<ShareLinkState>(reset);
    if (!replacement) throw new Error("Expected a replacement link");
    expect(replacement.url).not.toBe(created.url);
    expect(replacement.permission).toBe("comment");
    expect(replacement.expiresAt).toBe(created.expiresAt);
    expect((await t.api(`/api/s/${secret}`)).status).toBe(410);
    expect((await t.api(`/api/s/${secretOf(legacy.url)}`)).status).toBe(200);
    expect((await get()).legacy[0]).not.toHaveProperty("url");
    expect((await t.api(route, { method: "DELETE", bearer: token })).status).toBe(200);
    expect((await get()).link).toBeNull();
    expect((await t.api(`/api/s/${secretOf(replacement.url)}`)).status).toBe(410);
  });

  test("a link stored under an earlier secret still opens, and a reset makes one that can be shown", async () => {
    const { id: item } = await published(t, token, { slug: "rotated" });
    const route = `/api/artifacts/${item}/link`;
    const put = (permission: "view" | "comment") =>
      t.api(route, { method: "PUT", bearer: token, json: { permission } });
    const { link: made } = await json<ShareLinkState>(await put("view"));
    const secret = secretOf(made?.url ?? null);
    // What a changed SESSION_SECRET leaves behind: an envelope no key in use opens.
    const stored = and(eq(shareLinks.artifactId, item), eq(shareLinks.primary, true));
    const [row] = await t.server.db.select().from(shareLinks).where(stored);
    const envelope = JSON.parse(row?.tokenEnc as string);
    await t.server.db
      .update(shareLinks)
      .set({ tokenEnc: JSON.stringify({ ...envelope, wrapTag: Buffer.alloc(16, 1).toString("base64") }) })
      .where(stored);

    const got = await t.api(route, { bearer: token });
    expect(got.status).toBe(200);
    expect((await json<ShareLinkState>(got)).link).toEqual({
      url: null,
      permission: "view",
      expiresAt: null,
    });
    const changed = await put("comment");
    expect(changed.status).toBe(200);
    expect((await json<ShareLinkState>(changed)).link).toMatchObject({ url: null, permission: "comment" });
    expect((await t.api(`/api/s/${secret}`)).status).toBe(200);

    const reset = await json<ShareLinkState>(
      await t.api(`${route}/reset`, { method: "POST", bearer: token }),
    );
    expect(reset.link?.permission).toBe("comment");
    expect((await t.api(`/api/s/${secret}`)).status).toBe(410);
    expect((await t.api(`/api/s/${secretOf(reset.link?.url ?? null)}`)).status).toBe(200);
  });

  test("a link stored before the envelope moved is still shown", async () => {
    const { id: item } = await published(t, token, { slug: "sealed-before" });
    const [mine] = await t.server.db.select().from(shareLinks).limit(1);
    if (!mine) throw new Error("no share link to copy a creator from");
    await t.server.db.transaction(async (tx) => {
      // The envelope is bound to its own organization's id, which isn't this server's.
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.insert(shareLinks).values({
        id: SEALED_LINK.id,
        orgId: SEALED_LINK.orgId,
        artifactId: item,
        createdBy: mine.createdBy,
        createdAt: new Date(),
        permission: "view",
        primary: true,
        tokenHash: createHash("sha256").update(SEALED_LINK.secret).digest("hex"),
        tokenEnc: JSON.stringify(SEALED_LINK.envelope),
      });
    });
    const got = await json<ShareLinkState>(await t.api(`/api/artifacts/${item}/link`, { bearer: token }));
    expect(secretOf(got.link?.url ?? null)).toBe(SEALED_LINK.secret);
  });

  test("a restricted space hides primary URLs from a publisher without space management", async () => {
    const member = await makeAccount(t, orgId, "member");
    const project = "restricted-primary-links";
    const item = await published(t, member.token, { project, slug: "item" });
    const route = `/api/artifacts/${item.id}/link`;
    expect(
      (
        await t.api(`/api/projects/${project}/access`, {
          method: "PATCH",
          cookie: member.cookie,
          json: { restricted: true },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await t.api(`/api/projects/${project}/access/person:${member.id}`, {
          method: "DELETE",
          cookie: owner,
        })
      ).status,
    ).toBe(200);
    const save = (cookie: string) =>
      t.api(route, {
        method: "PUT",
        cookie,
        json: { permission: "view" },
      });
    expect((await save(member.cookie)).status).toBe(403);
    expect((await save(owner)).status).toBe(200);
    expect(await json(await t.api(route, { cookie: member.cookie }))).toEqual({ link: null, legacy: [] });
    expect((await t.api(`${route}/reset`, { method: "POST", cookie: member.cookie })).status).toBe(403);
  });

  test("an expired primary link can be replaced", async () => {
    const route = `/api/artifacts/${other}/link`;
    const put = async (expiresIn: "1d" | null) =>
      json<ShareLinkState>(
        await t.api(route, { method: "PUT", bearer: token, json: { permission: "view", expiresIn } }),
      );
    const { link: previous } = await put("1d");
    if (!previous) throw new Error("Expected a primary link");
    const oldToken = secretOf(previous.url);
    t.clock.advance(25 * 3600_000);
    expect((await json<ShareLinkState>(await t.api(route, { bearer: token }))).link).toBeNull();
    expect((await t.api(`/api/s/${oldToken}`)).status).toBe(410);
    const { link: replacement } = await put(null);
    expect(replacement?.url).not.toBe(previous?.url);
    expect(replacement?.expiresAt).toBeNull();
    expect((await t.api(`/api/s/${oldToken}`)).status).toBe(410);
    owner = await signIn(t, OWNER.email, OWNER.password);
  });

  test("guests can open a link without a name and give it on their first reply or comment", async () => {
    const route = `/api/artifacts/${id}/link`;
    const { link: primary } = await json<ShareLinkState>(
      await t.api(route, {
        method: "PUT",
        bearer: token,
        json: { permission: "view" },
      }),
    );
    if (!primary) throw new Error("Expected a primary link");
    const landing = `/api/s/${secretOf(primary.url)}/guest`;
    const first = await t.api(landing, { method: "POST", json: {} });
    expect(first.status).toBe(200);
    expect(await json(first)).toMatchObject({ artifact: { id } });
    const cookie = cookieOf(first);
    const threads = `/api/artifacts/${id}/threads`;
    const detail = () => t.api(`/api/artifacts/${id}`, { cookie });
    const send = (guestName?: string) =>
      t.api(threads, {
        method: "POST",
        cookie,
        json: { pageKey: "plan", anchor: null, body: "From a guest", version: 1, guestName },
      });
    const anonymousGuest = await json(await detail());
    expect(anonymousGuest).toMatchObject({ permissions: { comment: false } });
    expect((await send()).status).toBe(403);
    await t.api(route, { method: "PUT", bearer: token, json: { permission: "comment" } });
    expect(await json(await detail())).toMatchObject({ permissions: { guestNeedsName: true } });
    expect((await send()).status).toBe(400);

    const created = await json<{ id: string; author: unknown }>(await send("  Riley  "));
    expect(created.author).toEqual({ kind: "guest", name: "Riley" });
    expect((await send()).status).toBe(200);
    const nextGuest = cookieOf(await t.api(landing, { method: "POST", json: {} }));
    const reply = (guestName?: string) =>
      t.api(`/api/threads/${created.id}/comments`, {
        method: "POST",
        cookie: nextGuest,
        json: { body: "First reply", guestName },
      });
    expect((await reply()).status).toBe(400);
    expect(await json(await reply("Sam"))).toMatchObject({ author: { kind: "guest", name: "Sam" } });
    const reopened = cookieOf(await t.api(landing, { method: "POST", cookie, json: {} }));
    expect(reopened).toBe(cookie);
    expect(await json(await detail())).toMatchObject({ permissions: { guestNeedsName: false } });

    const member = await makeAccount(t, orgId, "member");
    expect((await t.api(`/api/artifacts/${id}`, { cookie: member.cookie })).status).toBe(404);
    const memberLink = cookieOf(await t.api(landing, { method: "POST", cookie: member.cookie, json: {} }));
    const session = `${member.cookie}; ${memberLink}`;
    expect(await json(await t.api(`/api/artifacts/${id}`, { cookie: session }))).toMatchObject({
      permissions: { comment: true, decide: false, guestNeedsName: false },
    });
    expect((await t.api("/api/me", { cookie: session })).status).toBe(200);
    expect(
      await json(
        await t.api(threads, {
          method: "POST",
          cookie: session,
          json: { pageKey: "plan", anchor: null, body: "From a member", version: 1 },
        }),
      ),
    ).toMatchObject({ author: { kind: "person" } });
    const frame = await contentFor(t, id, { cookie: session });
    expect((await frame.fetch("index.html")).status).toBe(200);
    await t.api(route, { method: "PUT", bearer: token, json: { permission: "view" } });
    expect(
      await json(await t.api(`/api/artifacts/${id}`, { cookie: `${owner}; ${memberLink}` })),
    ).toMatchObject({
      permissions: { comment: true, manage: true },
    });
    await t.api(route, { method: "DELETE", bearer: token });
    t.clock.advance(RECHECK_MS + 1);
    expect((await frame.fetch("index.html")).status).toBe(404);
  });

  test("a guest on a comment link: preview, name, read, comment", async () => {
    const { url } = await link("comment");
    const preview = (await (await t.api(`/api/s/${secretOf(url)}`)).json()) as Record<string, unknown>;
    expect(preview).toMatchObject({
      permission: "comment",
      needsName: true,
      sharedBy: "Zahin",
      artifact: { title: "Roadmap" },
    });
    const cover = await t.api(`/api/s/${secretOf(url)}/cover`, { redirect: "manual" });
    expect(cover.status).toBe(302);
    expect(
      new URL(cover.headers.get("location") ?? "").searchParams.get("response-content-disposition"),
    ).toBe("attachment");
    const cookie = await guestOn(url);
    expect(cookie).toContain("art_guest=");
    expect(
      ((await (await t.api(`/api/s/${secretOf(url)}`, { cookie })).json()) as { needsName: boolean })
        .needsName,
    ).toBe(false);
    expect((await t.api(`/api/artifacts/${id}`, { cookie })).status).toBe(200);
    expect((await t.api("/api/home", { cookie })).status).toBe(403);
    expect((await t.api("/api/me", { cookie })).status).toBe(403);

    const made = await t.api(`/api/artifacts/${id}/threads`, {
      method: "POST",
      cookie,
      json: { pageKey: "plan", anchor: null, body: "From a guest", version: 1 },
    });
    expect(made.status).toBe(200);
    const thread = (await made.json()) as { id: string; author: unknown };
    expect(thread.author).toEqual({ name: "Riley", kind: "guest" });
    expect((await t.api(`/api/threads/${thread.id}/resolve`, { method: "POST", cookie })).status).toBe(403);
    const decide = await t.api(`/api/artifacts/${id}/decisions`, {
      method: "POST",
      cookie,
      json: { version: 1, kind: "approved" },
    });
    expect(decide.status).toBe(403);
  });

  test("redeeming a link again preserves the first guest name", async () => {
    const { url } = await link("comment");
    const cookie = await guestOn(url);
    const redeemed = await t.api(`/api/s/${secretOf(url)}/guest`, {
      method: "POST",
      cookie,
      json: { name: "Different name" },
    });
    expect(redeemed.status).toBe(200);
    expect(await redeemed.json()).toMatchObject({ guest: { name: "Riley" } });
    const made = await t.api(`/api/artifacts/${id}/threads`, {
      method: "POST",
      cookie,
      json: { pageKey: "plan", anchor: null, body: "Still the same guest", version: 1 },
    });
    expect(made.status).toBe(200);
    expect(await made.json()).toMatchObject({ author: { name: "Riley", kind: "guest" } });
  });

  test("a view-only guest can read but not comment", async () => {
    const { url } = await link("view");
    const cookie = await guestOn(url, "Viewer");
    expect((await t.api(`/api/artifacts/${id}/threads`, { cookie })).status).toBe(200);
    const made = await t.api(`/api/artifacts/${id}/threads`, {
      method: "POST",
      cookie,
      json: { pageKey: "plan", anchor: null, body: "x", version: 1 },
    });
    expect(made.status).toBe(403);
  });

  test("revoking a link cuts guests off at once", async () => {
    const { url, link: created } = await link("comment");
    const cookie = await guestOn(url);
    expect((await t.api(`/api/artifacts/${id}`, { cookie })).status).toBe(200);
    expect(
      (await t.api(`/api/artifacts/${id}/links/${created.id}`, { method: "DELETE", bearer: token })).status,
    ).toBe(200);
    expect((await t.api(`/api/artifacts/${id}`, { cookie })).status).toBe(404);
    expect((await t.api(`/api/s/${secretOf(url)}`)).status).toBe(410);
  });

  test("an expiring link stops on time, and a guest is never past it", async () => {
    const { url } = await link("view", "1d");
    const cookie = await guestOn(url);
    t.clock.advance(23 * 3600_000);
    expect((await t.api(`/api/artifacts/${id}`, { cookie })).status).toBe(200);
    t.clock.advance(2 * 3600_000);
    expect((await t.api(`/api/artifacts/${id}`, { cookie })).status).toBe(404);
    expect(
      (await t.api(`/api/s/${secretOf(url)}/guest`, { method: "POST", json: { name: "x" } })).status,
    ).toBe(410);
    owner = await signIn(t, OWNER.email, OWNER.password);
  });

  test("a guest's rights stop at their artifact", async () => {
    const { url } = await link("comment");
    const cookie = await guestOn(url);
    expect((await t.api(`/api/artifacts/${other}`, { cookie })).status).toBe(404);
  });

  test("an admin can turn link sharing off", async () => {
    await t.api("/api/org", { method: "PATCH", cookie: owner, json: { settings: { linkSharing: false } } });
    const refused = await t.api(`/api/artifacts/${id}/links`, {
      method: "POST",
      bearer: token,
      json: { permission: "view" },
    });
    expect(refused.status).toBe(403);
    expect(
      (
        await t.api(`/api/artifacts/${id}/link`, {
          method: "PUT",
          bearer: token,
          json: { permission: "view" },
        })
      ).status,
    ).toBe(403);
    await t.api("/api/org", { method: "PATCH", cookie: owner, json: { settings: { linkSharing: true } } });
    const { url } = await link("view");
    const cookie = await guestOn(url);
    await t.api("/api/org", { method: "PATCH", cookie: owner, json: { settings: { linkSharing: false } } });
    expect((await t.api(`/api/artifacts/${id}`, { cookie })).status).toBe(404);
    expect((await t.api(`/api/s/${secretOf(url)}`)).status).toBe(410);
    await t.api("/api/org", { method: "PATCH", cookie: owner, json: { settings: { linkSharing: true } } });
    expect((await t.api(`/api/artifacts/${id}`, { cookie })).status).toBe(200);
  });

  test("archived: sharing is read-only", async () => {
    expect((await t.api(`/api/artifacts/${id}/archive`, { method: "POST", bearer: token })).status).toBe(200);
    expect(await code(await access({ email: "x@example.com", permission: "view" }))).toBe("read_only");
    expect(
      await code(
        await t.api(`/api/artifacts/${id}/links`, {
          method: "POST",
          bearer: token,
          json: { permission: "view" },
        }),
      ),
    ).toBe("read_only");
    expect((await t.api(`/api/artifacts/${id}/unarchive`, { method: "POST", bearer: token })).status).toBe(
      200,
    );
    expect((await link("view")).url).toContain("/s/");
  });

  test("the guest name limit, and 20 guests per IP per hour", async () => {
    const { url } = await link("view");
    expect(
      (await t.api(`/api/s/${secretOf(url)}/guest`, { method: "POST", json: { name: "x".repeat(61) } }))
        .status,
    ).toBe(400);
    // A new hour, so the guests earlier tests made don't count.
    t.clock.advance(3601_000);
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      statuses.push(
        (await t.api(`/api/s/${secretOf(url)}/guest`, { method: "POST", json: { name: "x" } })).status,
      );
    }
    expect(statuses).toEqual([...Array(20).fill(200), 429]);
  });

  // Each way of losing access, then the frame already open: the content host checks again within RECHECK_MS.
  const losses = {
    "a guest's link is revoked": async () => {
      const { url, link: created } = await link("comment");
      const cookie = await guestOn(url);
      const lose = () =>
        t.api(`/api/artifacts/${id}/links/${created.id}`, { method: "DELETE", bearer: token });
      return { auth: { cookie }, lose };
    },
    "a member is taken off the team it was shared with": async () => {
      const member = await makeAccount(t, orgId, "member");
      const made = await t.api("/api/teams", { method: "POST", cookie: owner, json: { name: "Frames" } });
      const { team } = await json<{ team: { id: string; slug: string } }>(made);
      const added = await t.api(`/api/teams/${team.slug}/members/${member.id}`, {
        method: "PUT",
        cookie: owner,
        json: { role: "member" },
      });
      expect(added.status).toBe(200);
      const shared = await t.api(`/api/artifacts/${id}/teams/${team.id}`, {
        method: "PUT",
        cookie: owner,
        json: { permission: "view" },
      });
      expect(shared.status).toBe(200);
      const lose = () =>
        t.api(`/api/teams/${team.slug}/members/${member.id}`, { method: "DELETE", cookie: owner });
      return { auth: { cookie: member.cookie }, lose };
    },
  };
  for (const [name, setUp] of Object.entries(losses)) {
    test(`an open frame stops within seconds when ${name}`, async () => {
      t.clock.advance(3601_000); // Past the guest limit earlier tests reached.
      owner = await signIn(t, OWNER.email, OWNER.password);
      const { auth, lose } = await setUp();
      const frame = await contentFor(t, id, auth);
      expect((await frame.fetch("index.html")).status).toBe(200);
      expect((await lose()).status).toBe(200);
      t.clock.advance(RECHECK_MS + 1);
      expect((await frame.fetch("index.html")).status).toBe(404);
    });
  }
});

describe("well-known webauthn", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
    await claim(t);
  });
  afterAll(() => t.stop());

  test("the home domain lists other viewer origins, never the content host", async () => {
    const response = await t.api("/.well-known/webauthn");
    expect(await response.json()).toEqual({ origins: ["https://art.example.org"] });
    const other = await t.api("/.well-known/webauthn", { headers: { Host: "art.example.org" } });
    expect(other.status).toBe(404);
  });
});
