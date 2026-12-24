import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { parseSearchQuery, type SearchOptions, SearchResults, withoutSearchFilter } from "@artifacts/schema";
import { eq } from "drizzle-orm";
import type { Caller } from "../../src/auth/caller.ts";
import { RateLimits } from "../../src/auth/rate-limit.ts";
import { systemClock } from "../../src/clock.ts";
import { artifacts, people } from "../../src/db/schema.ts";
import type { Deps } from "../../src/deps.ts";
import { beginSearch, OPEN_SEARCHES_MAX, WAITING_SEARCHES_MAX } from "../../src/library/search.ts";
import { claim, json, startTestServer, type TestServer } from "../helpers.ts";
import { makeAccount, makePerson, published, sessionFor } from "../publish-helper.ts";

describe("search tokens", () => {
  test("extracts all five filters and leaves the words and phrases", () => {
    expect(
      parseSearchQuery(
        'type:docs "current sprint" tag:"Release notes" space:studio owner:me status:"In review"',
      ),
    ).toEqual({
      text: '"current sprint"',
      filters: { type: "docs", tag: "Release notes", space: "studio", owner: "me", status: "In review" },
    });
  });

  test("keeps quoted free text, unknown keys and incomplete tokens", () => {
    expect(parseSearchQuery('"search type:docs" issue:42 tag:"half typed owner:me')).toEqual({
      text: '"search type:docs" issue:42 tag:"half typed owner:me',
      filters: {},
    });
  });

  test("last value wins, with case-insensitive keys and escaped quotes", () => {
    const query = String.raw`plan tag:alpha TYPE:docs TaG:"The \"nice\" one" owner:me`;
    expect(parseSearchQuery(query)).toEqual({
      text: "plan",
      filters: { type: "docs", tag: 'The "nice" one', owner: "me" },
    });
    expect(withoutSearchFilter(query, "tag")).toBe("plan TYPE:docs owner:me");
  });
});

describe("open searches", () => {
  test("one caller runs a few searches at once; more wait their turn, and past the line they're refused", async () => {
    const deps = { limits: new RateLimits(systemClock) } as unknown as Deps;
    const guest = (guestId: string) => ({ kind: "guest", guestId }) as unknown as Caller;
    const held = await Promise.all(
      Array.from({ length: OPEN_SEARCHES_MAX }, () => beginSearch(deps, guest("a"))),
    );
    const through: number[] = [];
    const line = Array.from({ length: WAITING_SEARCHES_MAX }, (_, i) =>
      beginSearch(deps, guest("a")).then((release) => {
        through.push(i);
        return release;
      }),
    );
    await expect(beginSearch(deps, guest("a"))).rejects.toMatchObject({ code: "rate_limited" });
    // Someone else isn't held up.
    (await beginSearch(deps, guest("b")))();
    expect(through).toEqual([]);
    held[0]?.();
    // Releasing twice frees one slot only.
    held[0]?.();
    (await line[0])?.();
    await line[1];
    expect(through).toEqual([0, 1]);
    for (const release of held.slice(1)) release();
    for (const waiting of line.slice(1)) (await waiting)();
    (await beginSearch(deps, guest("a")))();
  });
});

describe("viewer search filters", () => {
  let t: TestServer;
  let token: string;
  let member: Awaited<ReturnType<typeof makeAccount>>;
  let ownerId: string;

  const search = async (params: Record<string, string>, bearer = token) => {
    const response = await t.api(`/api/search?${new URLSearchParams(params)}`, { bearer });
    expect(response.status).toBe(200);
    return SearchResults.parse(await response.json());
  };
  const slugs = async (params: Record<string, string>, bearer = token) =>
    (await search(params, bearer)).artifacts.map(({ slug }) => slug);
  const options = async (bearer = token) => {
    const response = await t.api("/api/search/options", { bearer });
    expect(response.status).toBe(200);
    return json<SearchOptions>(response);
  };

  beforeAll(async () => {
    t = await startTestServer();
    const owner = await claim(t);
    token = owner.token;
    ownerId = owner.person.id;
    const ownerCookie = await sessionFor(t, owner.orgId, owner.person.id);
    member = await makeAccount(t, owner.orgId, "member");
    const hiddenOwner = await makePerson(t, owner.orgId, "member");
    await t.server.db.update(people).set({ name: "Avery Chen" }).where(eq(people.id, member.id));

    const brief = {
      project: "studio",
      projectName: "Product Studio",
      slug: "brief",
      title: "Filter test brief",
      summary: "Notes on the winter release",
    };
    await published(t, token, { ...brief, tags: ["Retired tag"] });
    const { id, version } = await published(t, token, { ...brief, tags: ["Release notes"] });
    expect(
      (
        await t.api(`/api/artifacts/${id}`, {
          method: "PATCH",
          cookie: ownerCookie,
          json: { type: "docs", properties: { ownerId: member.id, status: "In review" } },
        })
      ).status,
    ).toBe(200);
    t.clock.advance(1000);
    expect(
      (
        await t.api(`/api/artifacts/${id}/decisions`, {
          method: "POST",
          cookie: ownerCookie,
          json: { kind: "approved", version },
        })
      ).status,
    ).toBe(200);

    const deck = await published(t, token, {
      project: "archive-room",
      projectName: "studio",
      slug: "deck",
      title: "Filter test deck",
      tags: ["Release notes draft"],
    });
    const hidden = await published(t, token, {
      project: "secret-space",
      slug: "private",
      title: "Filter test private",
      tags: ["Release notes", "Private tag"],
      visibility: "me",
      summary: "Filter test confidential summary",
    });
    await t.server.db.update(artifacts).set({ type: "slides" }).where(eq(artifacts.id, deck.id));
    await t.server.db
      .update(artifacts)
      .set({
        type: "docs",
        properties: { ownerId: hiddenOwner.id, status: "Private status" },
      })
      .where(eq(artifacts.id, hidden.id));

    // A selective type must still return its match when newer title matches would fill the page.
    const [template] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, deck.id));
    if (!template) throw new Error("No deck fixture");
    await t.server.db.insert(artifacts).values(
      Array.from({ length: 25 }, (_, index) => ({
        id: Bun.randomUUIDv7(),
        orgId: template.orgId,
        projectId: template.projectId,
        publisherId: template.publisherId,
        slug: `distractor-${index}`,
        title: `Filter test distractor ${index}`,
        visibility: "org" as const,
        type: "slides" as const,
        updatedAt: new Date(t.clock.now().getTime() + 1000),
      })),
    );
  });
  afterAll(() => t.stop());

  test("both search routes count against the caller's open searches", async () => {
    const me = { kind: "person", person: { id: ownerId } } as unknown as Caller;
    const deps = t.server.deps;
    const held = await Promise.all(Array.from({ length: OPEN_SEARCHES_MAX }, () => beginSearch(deps, me)));
    const line = Array.from({ length: WAITING_SEARCHES_MAX }, () => beginSearch(deps, me));
    const routes = ["/api/search?q=brief", "/api/library/search?q=brief"];
    try {
      for (const route of routes) expect((await t.api(route, { bearer: token })).status).toBe(429);
    } finally {
      for (const release of held) release();
      for (const waiting of line) (await waiting)();
    }
    for (const route of routes) expect((await t.api(route, { bearer: token })).status).toBe(200);
  });

  test("every kind of result names its space as people see it", async () => {
    const { artifacts: titles, content } = await search({ q: "winter release" });
    expect(titles).toEqual([]);
    expect(content[0]).toMatchObject({ project: "studio", projectName: "Product Studio", slug: "brief" });
    const [brief] = (await search({ q: "test brief" })).artifacts;
    expect(brief).toMatchObject({ project: "studio", projectName: "Product Studio", slug: "brief" });
    const pages = (await search({ q: "mocks" })).pages.map((page) => page.projectName);
    expect(pages.length).toBeGreaterThan(0);
    expect(pages).not.toContain(undefined);
  });

  test("type filters before the 20-result limit", async () => {
    expect(await slugs({ q: "filter test" })).not.toContain("brief");
    expect((await slugs({ q: "filter test", type: "docs" })).sort()).toEqual(["brief", "private"]);
    // A half-typed or unknown type matches nothing instead of failing the search.
    expect(await slugs({ q: "filter test", type: "do" })).toEqual([]);
    expect(await slugs({ q: "brief", type: "unknown" })).toEqual([]);
  });

  test("tag matches one whole tag on the latest version only", async () => {
    expect((await slugs({ tag: "release NOTES" })).sort()).toEqual(["brief", "private"]);
    expect(await slugs({ tag: "Release" })).toEqual([]);
    expect(await slugs({ tag: "Retired tag" })).toEqual([]);
  });

  test("space matches a slug or name", async () => {
    expect(await slugs({ q: "filter test deck space:studio" })).toEqual(["deck"]);
    expect(await slugs({ q: "filter test", space: "Product Studio" })).toEqual(["brief"]);
  });

  test("a picker value matches only its space's slug, even when another space has that name", async () => {
    const studio = (await options()).space.filter(({ label }) => label === "Product Studio");
    expect(studio).toEqual([{ value: "slug:studio", label: "Product Studio" }]);
    expect(await slugs({ q: "filter test", space: "slug:studio" })).toEqual(["brief"]);
  });

  test("owner matches me, a person's ID, or a name and falls back to publisher", async () => {
    expect(await slugs({ owner: "me", type: "docs" })).toEqual([]);
    expect(await slugs({ owner: "me", space: "slug:studio" }, member.token)).toEqual(["brief"]);
    expect(await slugs({ owner: member.id })).toEqual(["brief"]);
    expect(await slugs({ owner: "Avery Chen" })).toEqual(["brief"]);
    expect(await slugs({ q: "filter test deck", owner: "me" })).toEqual(["deck"]);
  });

  test("status matches stored properties and caller-relative review status", async () => {
    expect(await slugs({ status: "In review" })).toEqual(["brief"]);
    expect(await slugs({ status: "property:in review" })).toEqual(["brief"]);
    expect(await slugs({ status: "approved" })).toEqual(["brief"]);
    expect(await slugs({ q: "filter test deck", status: "waiting" })).toEqual(["deck"]);
    expect(await slugs({ q: "filter test deck", status: "being_made" })).toEqual([]);
  });

  test("tokens combine with each other and URL filters, including filters without free text", async () => {
    expect(
      await slugs({
        q: 'filter test type:docs tag:"Release notes" space:studio owner:"Avery Chen" status:"In review"',
        type: "slides",
      }),
    ).toEqual(["brief"]);
    expect(await slugs({ q: "owner:me", tag: "Release notes" }, member.token)).toEqual(["brief"]);
    expect((await search({ q: "winter release space:studio" })).content).toContainEqual(
      expect.objectContaining({ slug: "brief", source: "summary" }),
    );
  });

  test("results and option lists expose only visible artifacts and their latest properties", async () => {
    const result = await search({ q: "filter test", type: "docs", tag: "Release notes" }, member.token);
    expect(result.artifacts.map(({ slug }) => slug)).toEqual(["brief"]);
    expect(
      Object.values(result)
        .flat()
        .map(({ slug }) => slug),
    ).not.toContain("private");
    expect(await slugs({ space: "secret-space" }, member.token)).toEqual([]);

    const visible = await options(member.token);
    expect(visible.tag).toContainEqual({ value: "release notes", label: "Release notes" });
    expect(visible.space).toContainEqual({ value: "slug:studio", label: "Product Studio" });
    expect(visible.owner).toContainEqual({ value: "me", label: "Me" });
    expect(visible.status).toContainEqual({ value: "property:in review", label: "In review" });
    expect(JSON.stringify(visible)).not.toMatch(/private|secret-space|retired tag/i);
    expect((await options()).owner).toContainEqual({ value: member.id, label: "Avery Chen" });
    expect((await t.api("/api/search/options")).status).toBe(401);
  });
});
