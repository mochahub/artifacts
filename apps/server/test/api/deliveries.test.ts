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
import { deliveries } from "../../src/db/schema.ts";
import { dispatch } from "../../src/deliveries/dispatcher.ts";
import { claim, cookieOf, OWNER, signIn, startTestServer, type TestServer } from "../helpers.ts";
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
  const artifact = async (slug: string) => (await published(t, owner.token, { slug })).id;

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
    const home = { environmentId: "home", threadId: "thread/one" };
    expect((await api(id, "home", "PUT", home)).status).toBe(200);
    expect((await state(id)).home).toMatchObject({
      machine: machine.label,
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
    expect((await state(id)).last?.status).toBe("sent");
  });

  test("holds guest comments until a member releases them", async () => {
    const id = await artifact("guest-delivery");
    const machine = await register("owner-router");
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
    const [job] = await poll(machine);
    expect(job?.target).toBeNull();
    expect(job?.route?.candidates).toHaveLength(2);
    if (!job) throw new Error("Missing router job");
    expect(
      (
        await result(machine, job.id, {
          outcome: "sent",
          target: { environmentId: machine.environmentId, threadId: "thread-two" },
          title: "Chosen by the router",
          delivery: "started",
          routedBy: "router",
        })
      ).status,
    ).toBe(200);
    expect((await state(id)).home).toMatchObject({ setBy: "router", title: "Chosen by the router" });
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

  test("asks for a thread, accepts an answer, retries and records permanent failures", async () => {
    const id = await artifact("asking-delivery");
    t.clock.advance(1);
    const machine = await register("answer");
    await comment(id);
    await api(id, "deliveries/send", "POST");
    const [job] = await poll(machine);
    if (!job) throw new Error("Missing router job");
    expect(
      (
        await result(machine, job.id, {
          outcome: "ask",
          reason: "An ambiguous match",
          candidates: [{ threadId: "thread-two", title: "Thread two", reason: "Same project" }],
        })
      ).status,
    ).toBe(200);
    expect((await state(id)).asking?.id).toBe(job.id);
    expect((await api(id, `deliveries/${job.id}/answer`, "POST", { threadId: "thread-two" })).status).toBe(
      200,
    );
    expect((await poll(machine))[0]?.target?.threadId).toBe("thread-two");
    expect((await result(machine, job.id, { outcome: "failed", error: "Offline", retry: true })).status).toBe(
      200,
    );
    expect(await poll(machine)).toEqual([]);
    t.clock.advance(MINUTE_MS);
    expect((await poll(machine))[0]?.id).toBe(job.id);
    expect(
      (await result(machine, job.id, { outcome: "failed", error: "Thread deleted", retry: false })).status,
    ).toBe(200);
    expect((await state(id)).last?.status).toBe("failed");
  });

  test("long polls until there is work, or the requested wait elapses", async () => {
    const machine = await register("long-poll");
    const started = performance.now();
    expect(await poll(machine, owner.token, 0.1)).toEqual([]);
    expect(performance.now() - started).toBeGreaterThanOrEqual(100);
    const id = await artifact("long-poll-delivery");
    await api(id, "home", "PUT", { environmentId: "long-poll", threadId: "thread/one" });
    const waiting = poll(machine, owner.token, 4);
    await comment(id);
    await api(id, "deliveries/send", "POST");
    await dispatch(t.server.deps);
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
    const start = (bearer = owner.token) =>
      t.api("/api/start", {
        method: "POST",
        bearer,
        json: {
          project: "camerabuddy",
          prompt: "Draft the release notes",
          type: "docs",
          connectorId: machine.id,
          t3ProjectId,
        },
      });
    expect((await start(person.token)).status).toBe(403);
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
    expect((await state(draft.id)).home?.setBy).toBe("start");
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
});
