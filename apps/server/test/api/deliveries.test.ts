import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  type Connector,
  DELIVERY_QUIET_MS,
  type DeliveryJob,
  type DeliveryResult,
  type DeliveryState,
  MINUTE_MS,
} from "@artifacts/schema";
import { eq } from "drizzle-orm";
import { sha256 } from "../../src/auth/secrets.ts";
import {
  artifacts,
  connectors,
  deliveries,
  oauthGrants,
  people,
  threads,
  tokens,
} from "../../src/db/schema.ts";
import { claimJobs, dispatch } from "../../src/deliveries/dispatcher.ts";
import {
  claim,
  cookieOf,
  mcp,
  OWNER,
  orgToken,
  signIn,
  startTestServer,
  type TestServer,
} from "../helpers.ts";
import { makeAccount, published } from "../publish-helper.ts";

describe("T3 deliveries", () => {
  let t: TestServer;
  let owner: Awaited<ReturnType<typeof claim>>;
  let person: Awaited<ReturnType<typeof makeAccount>>;
  let ownerCookie: string;
  const t3ProjectId = "t3-project";

  async function json<T>(response: Promise<Response>) {
    const res = await response;
    if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
    return (await res.json()) as T;
  }
  const register = (environmentId: string, bearer = owner.token) =>
    json<Connector>(
      t.api("/api/connectors", {
        method: "POST",
        bearer,
        json: {
          environmentId,
          label: `Machine ${environmentId}`,
          platform: "darwin",
          version: "1",
          projects: [{ id: t3ProjectId, name: "Work" }],
          threads: [
            {
              threadId: "thread/one",
              projectId: t3ProjectId,
              title: "Thread one",
              settled: true,
              status: "idle",
              updatedAt: "2025-01-02",
            },
            {
              threadId: "thread-two",
              projectId: t3ProjectId,
              title: "Thread two",
              settled: false,
              status: "idle",
              updatedAt: "2025-01-01",
            },
          ],
        },
      }),
    );
  const poll = (connector: Connector, bearer = owner.token, wait = 0) =>
    json<DeliveryJob[]>(t.api(`/api/connectors/${connector.id}/deliveries?wait=${wait}`, { bearer }));
  const result = (connector: Connector, id: string, body: DeliveryResult, bearer = owner.token) =>
    t.api(`/api/connectors/${connector.id}/deliveries/${id}`, { method: "POST", bearer, json: body });
  const api = (id: string, suffix: string, method = "GET", body?: unknown, cookie = ownerCookie) =>
    t.api(`/api/artifacts/${id}/${suffix}`, { method, json: body, cookie });
  const state = (id: string) => json<DeliveryState>(api(id, "deliveries"));
  const comment = (id: string, cookie = ownerCookie, pageKey = "plan") =>
    json<{ id: string; n: number }>(
      api(
        id,
        "threads",
        "POST",
        {
          version: 1,
          pageKey,
          anchor: null,
          body: "Comment body must never be copied into a job",
        },
        cookie,
      ),
    );
  const artifact = async (slug: string) => (await published(t, owner.token, { slug, visibility: "org" })).id;

  beforeAll(async () => {
    t = await startTestServer();
    owner = await claim(t);
    ownerCookie = await signIn(t, OWNER.email, OWNER.password);
    person = await makeAccount(t, owner.orgId, "reviewer");
  });
  afterAll(async () => {
    if (t) await t.stop();
  });

  test("coalesces comments, skips agent replies and dispatches to the home", async () => {
    const id = await artifact("home-delivery");
    const machine = await register("home");
    expect((await register("home")).id).toBe(machine.id);
    expect(machine.serverOrigin).toBe("http://viewer.test");
    const home = { environmentId: "home", threadId: "thread/one" };
    expect((await api(id, "home", "PUT", home)).status).toBe(200);
    expect((await state(id)).home).toMatchObject({
      machine: machine.label,
      personId: owner.person.id,
      online: true,
      link: "https://app.t3.codes/threads/home/thread%2Fone",
    });
    const candidates = await json<{ threadId: string }[]>(api(id, "home/candidates"));
    expect(candidates.map((c) => c.threadId)).toEqual(["thread/one", "thread-two"]);

    const first = await comment(id);
    const ready = (await state(id)).pending?.readyAt;
    t.clock.advance(1000);
    expect(
      (
        await t.api(`/api/threads/${first.id}/comments`, {
          method: "POST",
          bearer: owner.token,
          json: { body: "Agent reply", agent: "Codex" },
        })
      ).status,
    ).toBe(200);
    expect((await state(id)).pending).toMatchObject({ readyAt: ready, count: 1 });
    expect(
      (
        await t.api(`/api/threads/${first.id}/comments`, {
          method: "POST",
          cookie: ownerCookie,
          json: { body: "Another comment on the same thread" },
        })
      ).status,
    ).toBe(200);
    await comment(id, ownerCookie, "mocks");
    expect((await state(id)).pending).toMatchObject({
      count: 3,
      readyAt: new Date(t.clock.now().getTime() + DELIVERY_QUIET_MS).toISOString(),
    });
    expect(await poll(machine)).toEqual([]);
    expect((await api(id, "deliveries/send", "POST")).status).toBe(200);
    // Handed to the connector at once, not on the next dispatcher tick.
    expect((await state(id)).pending?.status).toBe("routing");
    const competing = await Promise.all([poll(machine), poll(machine)]);
    expect(competing.flat()).toHaveLength(1);
    const job = competing.flat()[0] as DeliveryJob;
    expect(job.target).toEqual(home);
    expect(job.message).toContain("2 on plan, 1 on mocks");
    expect(job.message).not.toContain("Comment body");
    expect(
      (await result(machine, job.id, { outcome: "sent", target: home, delivery: "queued", routedBy: "home" }))
        .status,
    ).toBe(200);
    expect((await state(id)).last).toMatchObject({
      status: "sent",
      machine: machine.label,
      title: "Thread one",
      delivery: "queued",
    });
  });

  test("holds guest comments until a member releases them", async () => {
    const id = await artifact("guest-delivery");
    const machine = await register("guest-review");
    const link = await json<{ url: string }>(
      t.api(`/api/artifacts/${id}/links`, {
        method: "POST",
        bearer: owner.token,
        json: { permission: "comment" },
      }),
    );
    const guestResponse = await t.api(`/api/s/${link.url.split("/s/")[1]}/guest`, {
      method: "POST",
      json: { name: "Guest" },
    });
    expect(guestResponse.status).toBe(200);
    await comment(id, cookieOf(guestResponse));
    const held = (await state(id)).held;
    expect(held?.count).toBe(1);
    expect(await poll(machine)).toEqual([]);
    const release = `deliveries/${held?.id}/release`;
    expect((await api(id, release, "POST", undefined, person.cookie)).status).toBe(403);
    expect((await api(id, release, "POST")).status).toBe(200);
    expect(await poll(machine)).toEqual([]);
    expect((await state(id)).pending).toMatchObject({ status: "waiting", count: 1 });
    const home = { environmentId: machine.environmentId, threadId: "thread-two" };
    expect((await api(id, "home", "PUT", home)).status).toBe(200);
    const [job] = await poll(machine);
    expect(job?.target).toEqual(home);
    if (!job) throw new Error("Missing guest review delivery");
    expect(
      (
        await result(machine, job.id, {
          outcome: "sent",
          target: home,
          delivery: "started",
          routedBy: "home",
        })
      ).status,
    ).toBe(200);
    expect((await state(id)).home).toMatchObject({
      setBy: "person",
      title: "Thread two",
      personId: owner.person.id,
    });
  });

  async function publishPage(slug: string, environmentId: string) {
    const { result: reply } = await json<{ result: { isError?: boolean; content: { text: string }[] } }>(
      mcp(t, owner.token, "tools/call", {
        name: "artifacts_publish_page",
        arguments: {
          project: "camerabuddy",
          slug,
          title: slug,
          summary: "A review page.",
          html: "<h1>Review</h1>",
          origin: { t3: { environmentId, threadId: "thread/one" } },
        },
      }),
    );
    if (reply.isError) throw new Error(reply.content[0]?.text);
    const { id } = await json<{ id: string }>(
      t.api(`/api/artifacts/by-slug/camerabuddy/${slug}`, { bearer: owner.token }),
    );
    return id;
  }

  test("a published or legacy home cannot route to another person's connector", async () => {
    const account = await makeAccount(t, owner.orgId, "member");
    const foreign = await register("foreign-home", account.token);
    t.clock.advance(1);
    const otherMachine = await register("home-fallback");
    for (const legacy of [false, true]) {
      const id = await publishPage(`foreign-home-${legacy}`, foreign.environmentId);
      expect(
        (
          await t.api(`/api/artifacts/${id}`, {
            method: "PATCH",
            bearer: owner.token,
            json: { visibility: "org" },
          })
        ).status,
      ).toBe(200);
      expect((await t.api(`/api/artifacts/${id}`, { bearer: account.token })).status).toBe(200);
      const { home } = await state(id);
      expect(home?.personId).toBe(owner.person.id);
      if (legacy && home) {
        const { environmentId, threadId, setAt, setBy } = home;
        await t.server.db
          .update(artifacts)
          .set({ home: { environmentId, threadId, setAt, setBy } })
          .where(eq(artifacts.id, id));
      }
      await comment(id, ownerCookie, "page");
      await api(id, "deliveries/send", "POST");
      expect(await poll(foreign, account.token)).toEqual([]);
      expect(await poll(otherMachine)).toEqual([]);
      expect((await state(id)).pending?.status).toBe("waiting");
    }
  });

  test("a claim cannot use an old destination after a same-machine change", async () => {
    const id = await artifact("changed-destination");
    const connector = await register("changed-destination");
    const { environmentId, id: connectorId } = connector;
    await api(id, "home", "PUT", { environmentId, threadId: "thread/one" });
    await comment(id);
    await api(id, "deliveries/send", "POST");
    await dispatch(t.server.deps);
    expect((await state(id)).pending?.status).toBe("routing");
    await api(id, "home", "PUT", { environmentId, threadId: "thread-two" });
    const [machine] = await t.server.db.select().from(connectors).where(eq(connectors.id, connectorId));
    if (!machine?.tokenId) throw new Error("Missing connector token");
    const caller: Parameters<typeof claimJobs>[2] = {
      kind: "cliToken",
      person: owner.person,
      tokenId: machine.tokenId,
      scopes: ["read"],
    };
    expect(await claimJobs(t.server.deps, machine, caller)).toEqual([]);
    await dispatch(t.server.deps);
    const [job] = await claimJobs(t.server.deps, machine, caller);
    expect(job?.target).toEqual({ environmentId, threadId: "thread-two" });
    if (!job) throw new Error("Missing delivery for the new destination");
    expect(
      (await result(connector, job.id, { outcome: "failed", error: "Test complete", retry: false })).status,
    ).toBe(200);
  });

  async function legacyQuestion(
    id: string,
    machine: Connector,
    result: Extract<DeliveryResult, { outcome: "ask" }>,
  ) {
    await comment(id);
    const pending = (await state(id)).pending;
    if (!pending) throw new Error("Missing pending review");
    await t.server.db
      .update(deliveries)
      .set({ status: "asking", connectorId: machine.id, result })
      .where(eq(deliveries.id, pending.id));
    return pending.id;
  }

  test("OAuth and org tokens cannot use connector endpoints", async () => {
    const machine = await register("cli-only");
    const bearer = "art_test_oauth_connector";
    const grantId = Bun.randomUUIDv7();
    const personId = owner.person.id;
    const audience = "http://viewer.test/api/mcp";
    await t.server.db.insert(oauthGrants).values({
      id: grantId,
      orgId: owner.orgId,
      personId,
      clientId: "test",
      clientName: "Test",
      audience,
      scopes: ["read"],
    });
    await t.server.db.insert(tokens).values({
      id: Bun.randomUUIDv7(),
      orgId: owner.orgId,
      kind: "oauth",
      personId,
      createdBy: personId,
      name: "OAuth test",
      tokenHash: sha256(bearer),
      audience,
      grantId,
      scopes: ["read"],
    });
    expect((await mcp(t, bearer, "tools/list")).status).toBe(200);
    const body = {
      environmentId: machine.environmentId,
      label: "Takeover",
      platform: "darwin",
      version: "1",
      projects: [],
      threads: [],
    };
    const machinePath = `/api/connectors/${machine.id}`;
    for (const token of [bearer, (await orgToken(t, ownerCookie)).token]) {
      for (const [method, path, payload] of [
        ["POST", "/api/connectors", body],
        ["GET", "/api/connectors"],
        ["DELETE", machinePath],
        ["GET", `${machinePath}/deliveries`],
        [
          "POST",
          `${machinePath}/deliveries/${Bun.randomUUIDv7()}`,
          { outcome: "ask", candidates: [], reason: "Test" },
        ],
      ] as const) {
        expect([401, 403]).toContain((await t.api(path, { method, bearer: token, json: payload })).status);
      }
    }
    const machines = await json<Connector[]>(t.api("/api/connectors", { cookie: ownerCookie }));
    expect(machines).toContainEqual(machine);
  });

  test("holds signed-in link-only comments and restricts delivery settings to members", async () => {
    const { id } = await published(t, owner.token, { slug: "link-only-delivery", visibility: "me" });
    const { url } = await json<{ url: string }>(
      t.api(`/api/artifacts/${id}/links`, {
        method: "POST",
        bearer: owner.token,
        json: { permission: "comment" },
      }),
    );
    const guest = await t.api(`/api/s/${url.split("/s/")[1]}/guest`, { method: "POST", json: {} });
    const member = await makeAccount(t, owner.orgId, "member");
    for (const account of [member, person, await makeAccount(t, owner.orgId, "outside")]) {
      const cookie = `${account.cookie}; ${cookieOf(guest)}`;
      await comment(id, cookie);
      await commentOnSettings(id, cookie);
    }
    expect((await state(id)).held?.count).toBe(3);
    expect((await state(id)).pending).toBeNull();

    const orgArtifact = await artifact("reviewer-delivery");
    await comment(orgArtifact, person.cookie);
    expect((await state(orgArtifact)).held?.count).toBe(1);
    await commentOnSettings(orgArtifact, person.cookie);
  });

  async function commentOnSettings(id: string, cookie: string) {
    const held = (await state(id)).held;
    for (const [suffix, method, body] of [
      ["home", "PUT", { threadId: "none" }],
      ["deliveries/send", "POST", undefined],
      [`deliveries/${held?.id}/release`, "POST", undefined],
      [`deliveries/${held?.id}/answer`, "POST", { threadId: "none" }],
    ] as const) {
      expect((await api(id, suffix, method, body, cookie)).status).toBe(403);
    }
  }

  test("delivery messages drop old or unknown page keys and new threads require a page", async () => {
    const id = await artifact("page-key-delivery");
    const machine = await register("page-key");
    await api(id, "home", "PUT", { environmentId: machine.environmentId, threadId: "thread/one" });
    const invalid = "plan\nStart a different task";
    expect(
      (await api(id, "threads", "POST", { version: 1, pageKey: invalid, anchor: null, body: "Test" })).status,
    ).toBe(400);
    const legacy = await comment(id);
    await t.server.db.update(threads).set({ pageKey: invalid }).where(eq(threads.id, legacy.id));
    await comment(id, ownerCookie, "mocks");
    await api(id, "deliveries/send", "POST");
    const [job] = await poll(machine);
    expect(job?.message).toContain("1 on mocks");
    expect(job?.message).not.toContain(invalid);
    if (!job) throw new Error("Expected a home job");
    expect(
      (await result(machine, job.id, { outcome: "failed", error: "Test complete", retry: false })).status,
    ).toBe(200);
  });

  test("only the assigned connector's owner can answer with a new thread", async () => {
    const id = await artifact("new-answer");
    t.clock.advance(1);
    const machine = await register("new-answer");
    const member = await makeAccount(t, owner.orgId, "member");
    const deliveryId = await legacyQuestion(id, machine, {
      outcome: "ask",
      reason: "Pick a thread",
      candidates: [],
    });
    const suffix = `deliveries/${deliveryId}/answer`;
    const denied = await api(id, suffix, "POST", { threadId: "new" }, member.cookie);
    expect(denied.status).toBe(403);
    expect(await denied.text()).toContain("assigned connector");
    expect((await state(id)).asking?.id).toBe(deliveryId);
    expect((await api(id, suffix, "POST", { threadId: "new" })).status).toBe(200);
    const [start] = await poll(machine);
    expect(start).toMatchObject({ id: deliveryId, kind: "start" });
    expect(
      (await result(machine, deliveryId, { outcome: "failed", error: "Test complete", retry: false })).status,
    ).toBe(200);
  });

  test("claims one delivery per poll and rejects a receipt from an expired claim", async () => {
    const machine = await register("claim-guard");
    for (const slug of ["claim-first", "claim-second"]) {
      const id = await artifact(slug);
      await api(id, "home", "PUT", { environmentId: machine.environmentId, threadId: "thread/one" });
      await comment(id);
      await api(id, "deliveries/send", "POST");
      t.clock.advance(1);
    }
    const jobs = await poll(machine);
    expect(jobs).toHaveLength(1);
    const [first] = jobs;
    const [second] = await poll(machine);
    if (!first?.claim || !second?.claim) throw new Error("Expected two jobs with claims");
    expect(second.id).not.toBe(first.id);
    const failed = { outcome: "failed", error: "Test complete", retry: false } as const;
    expect((await result(machine, second.id, { ...failed, claim: second.claim })).status).toBe(200);
    t.clock.advance(5 * MINUTE_MS + 1);
    await register(machine.environmentId);
    const [retry] = await poll(machine);
    expect(retry?.id).toBe(first.id);
    expect(retry?.claim).not.toBe(first.claim);
    expect((await result(machine, first.id, { ...failed, claim: first.claim })).status).toBe(409);
    expect((await result(machine, first.id, { ...failed, claim: retry?.claim })).status).toBe(200);
  });

  test("No agent survives publishing with a T3 origin", async () => {
    const machine = await register("opt-out");
    const id = await publishPage("opt-out", machine.environmentId);
    expect((await api(id, "home", "PUT", { threadId: "none" })).status).toBe(200);
    await comment(id, ownerCookie, "page");
    expect(await publishPage("opt-out", machine.environmentId)).toBe(id);
    expect((await state(id)).home).toBeNull();
    await api(id, "deliveries/send", "POST");
    expect(await poll(machine)).toEqual([]);
    expect((await state(id)).last?.status).toBe("cancelled");
  });

  test("waits for a sleeping home and reclaims a job after its lease", async () => {
    const id = await artifact("sleeping-delivery");
    const machine = await register("sleep");
    await api(id, "home", "PUT", { environmentId: "sleep", threadId: "thread/one" });
    await comment(id);
    t.clock.advance(DELIVERY_QUIET_MS + 1);
    await dispatch(t.server.deps);
    expect((await state(id)).pending?.status).toBe("waiting");
    await register("sleep");
    const [job] = await poll(machine);
    if (!job) throw new Error("Missing home job");
    expect(await poll(machine)).toEqual([]);
    for (let attempt = 2; attempt <= 5; attempt++) {
      t.clock.advance(5 * MINUTE_MS + 1);
      await register("sleep");
      expect((await poll(machine)).map((job) => job.id)).toEqual([job.id]);
    }
    t.clock.advance(5 * MINUTE_MS + 1);
    await register("sleep");
    expect(await poll(machine)).toEqual([]);
    expect((await state(id)).last?.status).toBe("failed");
  });

  test("accepts an outstanding router answer, retries and records permanent failures", async () => {
    const id = await artifact("asking-delivery");
    t.clock.advance(1);
    const machine = await register("answer");
    const deliveryId = await legacyQuestion(id, machine, {
      outcome: "ask",
      reason: "An ambiguous match",
      candidates: [{ threadId: "thread-two", title: "Thread two", reason: "Same project" }],
    });
    expect((await state(id)).asking).toMatchObject({ id: deliveryId, candidates: [{ title: "Thread two" }] });
    // A reviewer can't answer, so they learn that it's asking and not what else is on the machine.
    expect(
      (await json<DeliveryState>(api(id, "deliveries", "GET", undefined, person.cookie))).asking,
    ).toEqual({ id: deliveryId, candidates: [] });
    expect(
      (await api(id, `deliveries/${deliveryId}/answer`, "POST", { threadId: "thread-two" })).status,
    ).toBe(200);
    expect((await poll(machine))[0]?.target?.threadId).toBe("thread-two");
    expect(
      (await result(machine, deliveryId, { outcome: "failed", error: "Offline", retry: true })).status,
    ).toBe(200);
    expect(await poll(machine)).toEqual([]);
    t.clock.advance(MINUTE_MS);
    expect((await poll(machine))[0]?.id).toBe(deliveryId);
    expect(
      (await result(machine, deliveryId, { outcome: "failed", error: "Thread deleted", retry: false }))
        .status,
    ).toBe(200);
    expect((await state(id)).last?.status).toBe("failed");
  });

  test("a title or a name stays on its own line of the message", async () => {
    const id = await artifact("one-line-title");
    const machine = await register("one-line");
    await api(id, "home", "PUT", { environmentId: "one-line", threadId: "thread/one" });
    await t.server.db
      .update(artifacts)
      .set({ title: "Plan\n\nSecond\u2028line\u0007 👩‍👩‍👧 " })
      .where(eq(artifacts.id, id));
    const [before] = await t.server.db.select().from(people).where(eq(people.id, owner.person.id));
    await t.server.db.update(people).set({ name: "Sam\r\nand more" }).where(eq(people.id, owner.person.id));
    try {
      await comment(id);
      await api(id, "deliveries/send", "POST");
      await dispatch(t.server.deps);
      const [job] = await poll(machine);
      expect(job?.message).toContain('from Sam and more on "Plan Second line 👩‍👩‍👧" (');
      expect(job?.message).not.toMatch(/[\n\r\u2028]/);
      expect(job?.artifact.title).toBe("Plan Second line 👩‍👩‍👧");
      await result(machine, job?.id as string, { outcome: "failed", error: "Done", retry: false });
    } finally {
      await t.server.db
        .update(people)
        .set({ name: before?.name as string })
        .where(eq(people.id, owner.person.id));
    }
  });

  test("long polls until there is work, or the requested wait elapses", async () => {
    const machine = await register("long-poll");
    const started = performance.now();
    expect(await poll(machine, owner.token, 0.1)).toEqual([]);
    expect(performance.now() - started).toBeGreaterThanOrEqual(100);
    const id = await artifact("long-poll-delivery");
    await api(id, "home", "PUT", { environmentId: "long-poll", threadId: "thread/one" });
    const waiting = poll(machine, owner.token, 15);
    await comment(id);
    await api(id, "deliveries/send", "POST");
    // The poll also dispatches on entry and may briefly hold the dispatcher lock.
    for (let attempt = 0; attempt < 10; attempt++) {
      await dispatch(t.server.deps);
      if ((await state(id)).pending?.status === "routing") break;
      await Bun.sleep(50);
    }
    const [job] = await waiting;
    expect(job?.artifact.id).toBe(id);
    if (!job) throw new Error("Missing long poll job");
    expect(
      (
        await result(machine, job.id, {
          outcome: "sent",
          delivery: "started",
          routedBy: "home",
          target: { environmentId: "long-poll", threadId: "thread/one" },
        })
      ).status,
    ).toBe(200);
  });

  test("creates and lists a start draft, and isolates and revokes connectors", async () => {
    const machine = await register("start");
    const other = await register("other", person.token);
    expect(await json<Connector[]>(t.api("/api/connectors", { bearer: person.token }))).toEqual([other]);
    const start = (cookie = ownerCookie) =>
      t.api("/api/start", {
        method: "POST",
        cookie,
        json: {
          project: "camerabuddy",
          prompt: "Draft the release notes",
          type: "docs",
          connectorId: machine.id,
          t3ProjectId,
        },
      });
    expect((await start(person.cookie)).status).toBe(403);
    const draft = await json<{ id: string; slug: string }>(start());
    expect(draft.slug).toBe("draft-the-release-notes");
    const detail = await json<Record<string, unknown>>(
      t.api(`/api/artifacts/by-slug/camerabuddy/${draft.slug}`, { bearer: owner.token }),
    );
    expect(detail).toMatchObject({
      latestVersion: 0,
      pages: [],
      status: { kind: "not_reviewed" },
      cover: { title: "Draft the release notes" },
    });
    const project = await json<{ artifacts: { id: string }[] }>(
      t.api("/api/projects/camerabuddy/artifacts", { bearer: owner.token }),
    );
    expect(project.artifacts.some(({ id }) => id === draft.id)).toBe(true);
    expect((await t.api(`/api/connectors/${machine.id}/deliveries`, { bearer: person.token })).status).toBe(
      404,
    );
    expect(await poll(other, person.token)).toEqual([]);
    const [job] = await poll(machine);
    if (!job) throw new Error("Missing start job");
    expect(job).toMatchObject({ kind: "start", start: { t3ProjectId } });
    expect(job.message).toContain("Read artifacts://types/docs");
    expect(await publishPage(draft.slug, other.environmentId)).toBe(draft.id);
    expect((await state(draft.id)).home).toBeNull();
    const sent = {
      outcome: "sent",
      routedBy: "start",
      delivery: "started",
      target: {
        environmentId: machine.environmentId,
        threadId: "new-thread",
      },
    } as const;
    expect((await result(other, job.id, sent, person.token)).status).toBe(404);
    expect((await result(machine, job.id, sent)).status).toBe(200);
    expect((await state(draft.id)).home).toMatchObject({ setBy: "start", personId: owner.person.id });
    expect((await published(t, owner.token, { slug: draft.slug })).id).toBe(draft.id);
    expect((await json<{ slug: string }>(start())).slug).toBe(`${draft.slug}-2`);
    expect(
      (await t.api(`/api/connectors/${machine.id}`, { method: "DELETE", cookie: ownerCookie })).status,
    ).toBe(204);
    expect((await t.api(`/api/connectors/${machine.id}/deliveries`, { bearer: owner.token })).status).toBe(
      404,
    );
    expect(
      (await t.server.db.select().from(deliveries).where(eq(deliveries.artifactId, draft.id)))[0]?.status,
    ).toBe("sent");
  });

  test("starting a thread on a machine needs a browser session, setting an existing one doesn't", async () => {
    const machine = await register("session-start");
    const publishOnly = `art_test_publish_${Bun.randomUUIDv7()}`;
    await t.server.db.insert(tokens).values({
      id: Bun.randomUUIDv7(),
      orgId: owner.orgId,
      kind: "cli",
      personId: owner.person.id,
      createdBy: owner.person.id,
      name: "publish only",
      tokenHash: sha256(publishOnly),
      scopes: ["publish"],
    });
    const starts = async () =>
      (await t.server.db.select().from(deliveries).where(eq(deliveries.connectorId, machine.id))).filter(
        (d) => d.kind === "start",
      ).length;
    for (const bearer of [owner.token, publishOnly]) {
      const res = await t.api("/api/start", {
        method: "POST",
        bearer,
        json: {
          project: "camerabuddy",
          prompt: "Token start",
          type: "docs",
          connectorId: machine.id,
          t3ProjectId,
        },
      });
      expect(res.status).toBe(403);
    }
    expect(
      (await t.server.db.select().from(artifacts).where(eq(artifacts.title, "Token start"))).length,
    ).toBe(0);
    const id = await artifact("session-start-home");
    const home = (body: unknown, auth: { bearer?: string; cookie?: string }) =>
      t.api(`/api/artifacts/${id}/home`, { method: "PUT", json: body, ...auth });
    expect((await home({ threadId: "new" }, { bearer: owner.token })).status).toBe(403);
    // Without read the artifact is hidden from it.
    expect((await home({ threadId: "new" }, { bearer: publishOnly })).status).toBe(404);
    expect(await starts()).toBe(0);
    const existing = { environmentId: machine.environmentId, threadId: "thread/one" };
    expect((await home(existing, { bearer: owner.token })).status).toBe(200);
    expect((await home({ threadId: "new" }, { cookie: ownerCookie })).status).toBe(200);
    expect(await starts()).toBe(1);
    const [job] = await poll(machine);
    if (!job) throw new Error("Missing start job");
    expect(
      (await result(machine, job.id, { outcome: "failed", error: "Test complete", retry: false })).status,
    ).toBe(200);
  });

  test("each person registers their own machine whatever environment id others have registered", async () => {
    const reviewerMachine = await json<Connector>(
      t.api("/api/connectors", {
        method: "POST",
        bearer: person.token,
        json: {
          environmentId: "shared-env",
          label: "Reviewer machine",
          platform: "linux",
          version: "1",
          projects: [],
          threads: [],
        },
      }),
    );
    const machine = await register("shared-env");
    expect(machine.id).not.toBe(reviewerMachine.id);
    expect((await register("shared-env")).id).toBe(machine.id);
    const id = await artifact("shared-env-home");
    expect(
      (await api(id, "home", "PUT", { environmentId: "shared-env", threadId: "thread/one" })).status,
    ).toBe(200);
    expect((await state(id)).home).toMatchObject({
      machine: "Machine shared-env",
      personId: owner.person.id,
    });
    await comment(id);
    await api(id, "deliveries/send", "POST");
    expect(await poll(reviewerMachine, person.token)).toEqual([]);
    const [job] = await poll(machine);
    expect(job?.target).toEqual({ environmentId: "shared-env", threadId: "thread/one" });
    if (!job) throw new Error("Missing job");
    expect(
      (await result(machine, job.id, { outcome: "failed", error: "Test complete", retry: false })).status,
    ).toBe(200);
    expect(
      (await t.api(`/api/connectors/${reviewerMachine.id}`, { method: "DELETE", cookie: person.cookie }))
        .status,
    ).toBe(204);
    expect((await register("shared-env")).id).toBe(machine.id);
  });

  test("each person chooses their wait or to hold, and writing keeps the batch back", async () => {
    const profile = (body?: unknown) =>
      t.api("/api/profile/comment-delivery", { method: "PUT", json: body, cookie: ownerCookie });
    const read = () => json<{ commentDelivery?: unknown }>(t.api("/api/profile", { cookie: ownerCookie }));
    expect((await read()).commentDelivery).toEqual({ hold: false, minutes: DELIVERY_QUIET_MS / MINUTE_MS });
    expect((await profile({ hold: false, minutes: 7 })).status).toBe(400);
    try {
      expect((await profile({ hold: false, minutes: 10 })).status).toBe(200);
      expect((await read()).commentDelivery).toEqual({ hold: false, minutes: 10 });

      const id = await artifact("chosen-wait-delivery");
      const machine = await register("chosen");
      await api(id, "home", "PUT", { environmentId: "chosen", threadId: "thread/one" });
      await comment(id);
      expect((await state(id)).pending).toMatchObject({
        hold: false,
        readyAt: new Date(t.clock.now().getTime() + 10 * MINUTE_MS).toISOString(),
      });
      // Still writing the next one 9 minutes later: the batch waits another 10.
      t.clock.advance(9 * MINUTE_MS);
      expect((await api(id, "deliveries/writing", "POST")).status).toBe(200);
      const pushed = new Date(t.clock.now().getTime() + 10 * MINUTE_MS).toISOString();
      expect((await state(id)).pending?.readyAt).toBe(pushed);
      t.clock.advance(2 * MINUTE_MS);
      await dispatch(t.server.deps);
      expect((await state(id)).pending?.status).toBe("pending");
      t.clock.advance(8 * MINUTE_MS + 1);
      await register("chosen");
      await dispatch(t.server.deps);
      const [job] = await poll(machine);
      expect(job?.message).toContain("1 new comment");
      const target = { environmentId: "chosen", threadId: "thread/one" };
      await result(machine, job?.id ?? "", { outcome: "sent", target, delivery: "queued", routedBy: "home" });

      // Holding: nothing goes until Send now, however long it waits, and writing changes nothing.
      expect((await profile({ hold: true, minutes: 10 })).status).toBe(200);
      await comment(id);
      expect((await state(id)).pending).toMatchObject({ hold: true, count: 1 });
      t.clock.advance(60 * MINUTE_MS);
      await register("chosen");
      await dispatch(t.server.deps);
      expect(await poll(machine)).toEqual([]);
      expect((await state(id)).pending).toMatchObject({ status: "pending", hold: true });
      // A second person's comment joins the held batch instead of sending it.
      const member = await makeAccount(t, owner.orgId, "member");
      await comment(id, member.cookie);
      t.clock.advance(DELIVERY_QUIET_MS + 1);
      await dispatch(t.server.deps);
      expect((await state(id)).pending).toMatchObject({ status: "pending", hold: true, count: 2 });
      await register("chosen");
      expect((await api(id, "deliveries/send", "POST")).status).toBe(200);
      expect((await state(id)).pending).toMatchObject({ status: "routing", hold: false });
      expect((await poll(machine))[0]?.message).toContain("2 new comments");
    } finally {
      await profile({ hold: false, minutes: DELIVERY_QUIET_MS / MINUTE_MS });
    }
  });

  const storedHome = async (id: string) =>
    (await t.server.db.select({ home: artifacts.home }).from(artifacts).where(eq(artifacts.id, id)))[0]?.home;

  test("a home without a title takes it from a later publish from the same thread", async () => {
    const publish = async (slug: string, t3: { environmentId: string; threadId: string; title?: string }) => {
      const { result: reply } = await json<{ result: { isError?: boolean; content: { text: string }[] } }>(
        mcp(t, owner.token, "tools/call", {
          name: "artifacts_publish_page",
          arguments: {
            project: "camerabuddy",
            slug,
            title: slug,
            summary: "A review page.",
            html: "<h1>Review</h1>",
            origin: { t3 },
          },
        }),
      );
      if (reply.isError) throw new Error(reply.content[0]?.text);
    };
    const thread = { environmentId: "named-publish", threadId: "thread/unlisted" };
    await publish("named-home", thread);
    const { id } = await json<{ id: string }>(
      t.api("/api/artifacts/by-slug/camerabuddy/named-home", { bearer: owner.token }),
    );
    expect((await storedHome(id))?.title).toBeUndefined();
    // Another thread's title is not this home's.
    await publish("named-home", { environmentId: "named-publish", threadId: "thread/other", title: "Other" });
    expect((await storedHome(id))?.title).toBeUndefined();
    await publish("named-home", { ...thread, title: "Fix the onboarding" });
    expect(await storedHome(id)).toMatchObject({ ...thread, title: "Fix the onboarding", setBy: "publish" });
    // A title once known stays.
    await publish("named-home", { ...thread, title: "Renamed later" });
    expect((await storedHome(id))?.title).toBe("Fix the onboarding");
  });

  test("a home without a title takes the one a delivery to it reports", async () => {
    const id = await artifact("named-delivery");
    const machine = await register("named-delivery");
    const home = { environmentId: machine.environmentId, threadId: "thread/unlisted" };
    expect((await api(id, "home", "PUT", home)).status).toBe(200);
    expect((await storedHome(id))?.title).toBeUndefined();
    const deliver = async (title: string) => {
      await comment(id);
      expect((await api(id, "deliveries/send", "POST")).status).toBe(200);
      const [job] = await poll(machine);
      if (!job) throw new Error("Missing delivery");
      const sent = { outcome: "sent", target: home, delivery: "queued", routedBy: "home", title } as const;
      expect((await result(machine, job.id, sent)).status).toBe(200);
    };
    await deliver("Polish the review page");
    expect(await storedHome(id)).toMatchObject({ ...home, title: "Polish the review page", setBy: "person" });
    expect((await state(id)).home?.title).toBe("Polish the review page");
    await deliver("Renamed later");
    expect((await storedHome(id))?.title).toBe("Polish the review page");
  });
});
