import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  type AgentJob,
  CLI_SCOPES,
  type Connector,
  type DeliveryJob,
  type DocState,
  RUN_MAX_MS,
  type Run,
} from "@artifacts/schema";
import { and, eq } from "drizzle-orm";
import { artifacts, deliveries, editRuns, suggestions, tokens, versions } from "../../src/db/schema.ts";
import { expireRuns } from "../../src/editing/runs.ts";
import { claim, json, mcp, OWNER, signIn, startTestServer, type TestServer } from "../helpers.ts";

describe("Delegate jobs when their runs end", () => {
  let t: TestServer;
  let token: string;
  let cookie: string;
  let machine: Connector;
  const queries: string[] = [];
  const agent = () => ({ bearer: token });
  const person = () => ({ cookie });
  const post = (path: string, auth: { bearer?: string; cookie?: string }, body: object = {}) =>
    t.api(path, { method: "POST", ...auth, json: body });
  const answer = async <T>(response: Promise<Response>, status = 200): Promise<T> => {
    const res = await response;
    const text = await res.text();
    if (res.status !== status) throw new Error(`${res.status}: ${text}`);
    return JSON.parse(text) as T;
  };
  const publish = async (slug: string, role = "page", markdown = "# Plan\n\nThe plan.\n") => {
    const made = await mcp(t, token, "tools/call", {
      name: "artifacts_publish_article",
      arguments: { project: "brain", slug, title: slug, summary: "The plan.", role, markdown },
    });
    expect((await json<{ result: { isError?: boolean } }>(made)).result.isError).toBeFalsy();
    const [row] = await t.server.db.select().from(artifacts).where(eq(artifacts.slug, slug));
    if (!row) throw new Error("No published page");
    return row.id;
  };
  const poll = () =>
    answer<DeliveryJob[]>(t.api(`/api/connectors/${machine.id}/deliveries?wait=0&jobs=1`, agent()));
  const readJob = async (id: string) => {
    const [row] = await t.server.db.select().from(deliveries).where(eq(deliveries.id, id));
    if (!row) throw new Error("No delivery");
    return row;
  };
  const readRun = async (id: string) => {
    const [row] = await t.server.db.select().from(editRuns).where(eq(editRuns.id, id));
    if (!row) throw new Error("No run");
    return row;
  };
  const ask = (id: string, kind: "delegate" | "source" = "delegate") =>
    answer<AgentJob>(
      post(
        `/api/artifacts/${id}/jobs`,
        person(),
        kind === "delegate" ? { kind, goal: "Extend the plan" } : { kind },
      ),
      201,
    );
  const take = async (page: string) => {
    const asked = await ask(page);
    const [job] = await poll();
    expect(job?.id).toBe(asked.id);
    const run = (await readJob(asked.id)).job?.run;
    if (!job || !run) throw new Error("The machine did not take a run");
    return { job, run };
  };
  const receipt = (job: DeliveryJob) =>
    post(`/api/connectors/${machine.id}/deliveries/${job.id}`, agent(), {
      claim: job.claim,
      outcome: "sent",
      delivery: "started",
      routedBy: "start",
      target: { environmentId: machine.environmentId, threadId: `session:${job.id}` },
    });
  const ops = (page: string, run: string, markdown = "An addition to the plan.") =>
    answer<{ results: { outcome: string }[]; agents: { reason: string } }>(
      post(`/api/artifacts/${page}/doc/ops`, agent(), {
        run,
        ops: [{ op: "insert", after: null, markdown }],
      }),
    );

  beforeAll(async () => {
    t = await startTestServer({}, { onQuery: (query) => queries.push(query) });
    ({ token } = await claim(t));
    cookie = await signIn(t, OWNER.email, OWNER.password);
    await t.server.db.update(tokens).set({ scopes: [...CLI_SCOPES] });
    await answer(post("/api/wikis", agent(), { slug: "brain", name: "Brain" }), 201);
  });
  afterAll(() => t?.stop());

  beforeEach(async () => {
    await t.server.db.delete(deliveries);
    machine = await answer<Connector>(
      post("/api/connectors", agent(), {
        environmentId: "test-machine",
        label: "Test machine",
        platform: "linux",
        version: "1",
        projects: [],
        threads: [],
      }),
    );
    await poll();
  });

  test("finishes before the receipt, with both states committed before editors are told", async () => {
    const page = await publish("early-finish");
    expect(
      (
        await t.api(`/api/artifacts/${page}/doc/maintained`, {
          method: "PUT",
          ...person(),
          json: { agentMaintained: true },
        })
      ).status,
    ).toBe(200);
    const { job, run } = await take(page);
    expect((await ops(page, run)).results).toMatchObject([{ outcome: "applied" }]);

    const { docs } = t.server.deps;
    if (!docs) throw new Error("No editor notifications");
    const notices: Promise<unknown>[] = [];
    const notify = docs.notify;
    docs.notify = (artifact, kind, payload) => {
      const event = payload as { t?: string; id?: string };
      if (artifact === page && kind === "c" && (event.id === run || event.id === job.id)) {
        // The test pool rejects queries sent from inside a transaction.
        notices.push(
          Promise.all([readRun(run), readJob(job.id)]).then(
            ([ended, delivery]) => ({ payload, run: ended.status, job: delivery.outcome }),
            (error: unknown) => ({ error: String(error) }),
          ),
        );
      }
      notify.call(docs, artifact, kind, payload);
    };
    queries.length = 0;
    try {
      expect(
        await answer<Run>(post(`/api/runs/${run}/finish`, agent(), { message: "Added a line." })),
      ).toMatchObject({ status: "finished", version: 2 });
      expect(await Promise.all(notices)).toEqual([
        { payload: { t: "job", id: job.id, state: "done" }, run: "finished", job: "done" },
        { payload: { t: "run", id: run, status: "finished" }, run: "finished", job: "done" },
      ]);
    } finally {
      docs.notify = notify;
    }
    const content = queries.findIndex((query) =>
      /pg_advisory_xact_lock\(hashtextextended\(\$1, 0\)\)/.test(query),
    );
    const threads = queries.findIndex((query) =>
      /pg_advisory_xact_lock\(hashtextextended\(\$1, 1\)\)/.test(query),
    );
    const delivery = queries.findIndex(
      (query) => query.includes('from "deliveries"') && query.endsWith("for update"),
    );
    const change = queries.findIndex((query) => query.startsWith('update "edit_runs"'));
    expect(content).toBeGreaterThanOrEqual(0);
    expect(threads).toBeGreaterThan(content);
    expect(delivery).toBeGreaterThan(threads);
    expect(change).toBeGreaterThan(delivery);

    expect(await readJob(job.id)).toMatchObject({ outcome: "done", finishedAt: t.clock.now(), sentAt: null });
    await answer(receipt(job));
    expect(await readJob(job.id)).toMatchObject({
      status: "sent",
      outcome: "done",
      claimedAt: null,
      sentAt: t.clock.now(),
      target: { threadId: `session:${job.id}` },
    });
    expect(await answer<DocState>(t.api(`/api/artifacts/${page}/doc`, person()))).toMatchObject({
      job: null,
      runs: [],
    });
  });

  test("a failed direct checkpoint leaves the run, job and version as they were", async () => {
    const page = await publish("finish-retry");
    expect(
      (
        await t.api(`/api/artifacts/${page}/doc/maintained`, {
          method: "PUT",
          ...person(),
          json: { agentMaintained: true },
        })
      ).status,
    ).toBe(200);
    const { job, run } = await take(page);
    await answer(receipt(job));
    expect((await ops(page, run, "A unique addition.")).results).toMatchObject([{ outcome: "applied" }]);
    const finish = () => post(`/api/runs/${run}/finish`, agent());
    const { bucket } = t.server;
    const put = bucket.put;
    bucket.put = () => Promise.reject(new Error("The bucket is unavailable"));
    try {
      expect((await finish()).status).toBe(500);
    } finally {
      bucket.put = put;
    }
    expect(await readRun(run)).toMatchObject({ status: "active", finishedAt: null, version: null });
    expect(await readJob(job.id)).toMatchObject({ status: "sent", finishedAt: null, outcome: null });
    expect(
      await t.server.db
        .select()
        .from(versions)
        .where(and(eq(versions.artifactId, page), eq(versions.n, 2))),
    ).toEqual([]);
    expect(await answer<Run>(finish())).toMatchObject({ status: "finished", version: 2 });
    expect(await readJob(job.id)).toMatchObject({ outcome: "done" });
  });

  test("finish and cancel racing on one run produce one terminal outcome", async () => {
    const page = await publish("finish-or-cancel");
    const { job, run } = await take(page);
    await answer(receipt(job));
    const [finish, cancel] = await Promise.all([
      post(`/api/runs/${run}/finish`, agent()),
      post(`/api/runs/${run}/cancel`, person()),
    ]);
    expect([finish.status, cancel.status].sort()).toEqual([200, 409]);
    expect(await readRun(run)).toMatchObject({
      status: finish.ok ? "finished" : "cancelled",
      finishedAt: t.clock.now(),
    });
    expect(await readJob(job.id)).toMatchObject(
      finish.ok ? { outcome: "done" } : { status: "cancelled", outcome: "stopped" },
    );
    expect((await ops(page, run)).agents.reason).toBe("no_edit");
  });

  test.each(["accept", "reject"] as const)(
    "%ss an active suggestion run and settles its job",
    async (action) => {
      const page = await publish(`decision-${action}`);
      const { job, run } = await take(page);
      await answer(receipt(job));
      expect((await ops(page, run)).results).toMatchObject([{ outcome: "suggested" }]);
      const status = action === "accept" ? "accepted" : "rejected";
      expect(await answer<Run>(post(`/api/runs/${run}/${action}`, person()))).toMatchObject({ status });
      expect(await readJob(job.id)).toMatchObject({
        status: "sent",
        outcome: "done",
        finishedAt: t.clock.now(),
      });
      expect(await t.server.db.select().from(suggestions).where(eq(suggestions.runId, run))).toMatchObject([
        { status },
      ]);
    },
  );

  test.each(["sweep", "start"] as const)("expires the job and run together on %s", async (trigger) => {
    const page = await publish(`expiry-${trigger}`);
    const { job, run } = await take(page);
    await answer(receipt(job));
    t.clock.advance(RUN_MAX_MS);
    expect(await expireRuns(t.server.deps, page)).toEqual([]);
    t.clock.advance(1);
    if (trigger === "sweep")
      expect(await expireRuns(t.server.deps)).toContainEqual({ id: run, artifactId: page });
    else {
      const next = await answer<Run>(
        post(`/api/artifacts/${page}/doc/runs`, agent(), { goal: "Another pass" }),
        201,
      );
      expect(next.status).toBe("active");
    }
    expect(await readRun(run)).toMatchObject({ status: "expired", finishedAt: t.clock.now() });
    expect(await readJob(job.id)).toMatchObject({
      status: "sent",
      outcome: "stopped",
      finishedAt: t.clock.now(),
    });
  });

  test.each(["restore", "publish"] as const)(
    "retiring a draft via %s cancels its active Delegate",
    async (method) => {
      const slug = `retired-${method}`;
      const page = await publish(slug);
      const { job, run } = await take(page);
      await answer(receipt(job));
      expect((await t.api(`/api/artifacts/${page}/doc/draft`, person())).status).toBe(200);
      if (method === "restore") await answer(post(`/api/artifacts/${page}/versions/1/restore`, person()));
      else await publish(slug, "page", "# Plan\n\nA new version.\n");
      expect(await readRun(run)).toMatchObject({ status: "cancelled", finishedAt: t.clock.now() });
      expect(await readJob(job.id)).toMatchObject({ status: "cancelled", outcome: "stopped" });
    },
  );

  test.each(["archive", "delete"] as const)(
    "%s immediately cancels open Delegate and source jobs",
    async (action) => {
      const page = await publish(`closed-${action}`, "source");
      const { job, run } = await take(page);
      await answer(receipt(job));
      const source = await ask(page, "source");
      expect((await readJob(source.id)).finishedAt).toBeNull();
      await answer(post(`/api/artifacts/${page}/${action}`, person()));
      expect(await readRun(run)).toMatchObject({ status: "cancelled", finishedAt: t.clock.now() });
      expect(await readJob(job.id)).toMatchObject({ status: "cancelled", outcome: "stopped" });
      expect(await readJob(source.id)).toMatchObject({ status: "cancelled", finishedAt: t.clock.now() });
    },
  );

  test("archiving cancels a queued Delegate and a separately started run", async () => {
    const page = await publish("queued-on-archive");
    const job = await ask(page);
    const run = await answer<Run>(
      post(`/api/artifacts/${page}/doc/runs`, agent(), { goal: "A separate run" }),
      201,
    );
    expect((await readJob(job.id)).job?.run).toBeUndefined();
    await answer(post(`/api/artifacts/${page}/archive`, person()));
    expect(await readJob(job.id)).toMatchObject({ status: "cancelled", finishedAt: t.clock.now() });
    expect(await readRun(run.id)).toMatchObject({ status: "cancelled", finishedAt: t.clock.now() });
  });
});
