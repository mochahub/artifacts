import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  artifacts,
  librarianAttempts,
  librarianConfig,
  librarianEvents,
  librarianInbox,
  librarianMonths,
  librarianProposals,
  librarianReceipts,
  librarianRuns,
  projects,
  versions,
} from "../src/db/schema.ts";
import { purgeSubmittedSources, retainLibrarian } from "../src/jobs/retired-librarian.ts";
import { claim, code, OWNER, orgToken, signIn, startTestServer, type TestServer } from "./helpers.ts";
import { makePerson, publish, published, sessionFor } from "./publish-helper.ts";

// What an older server left behind: its rows are still cleared on time, and its imports stay as they are.
const DAY = 86_400_000;
let t: TestServer;
let token: string;
let cookie: string;
let orgId: string;
let wikiId: string;

beforeAll(async () => {
  t = await startTestServer();
  ({ token, orgId } = await claim(t));
  cookie = await signIn(t, OWNER.email, OWNER.password);
  wikiId = crypto.randomUUID();
  await t.server.db
    .insert(projects)
    .values({ id: wikiId, orgId, slug: "old-wiki", name: "Old wiki", kind: "wiki" });
  await t.server.db.insert(librarianConfig).values({ orgId });
});
afterAll(() => t.stop());

type Inbox = typeof librarianInbox.$inferInsert;
async function submission(submittedBy: string, values: Partial<Inbox> = {}) {
  const id = crypto.randomUUID();
  const key = `librarian/${orgId}/${id}/original`;
  await t.server.deps.bucket.put(key, "private file");
  await t.server.db.insert(librarianInbox).values({
    id,
    orgId,
    wikiId,
    submittedBy,
    kind: "text",
    title: "Private",
    input: { kind: "text", title: "Private", text: "private text" },
    note: "private note",
    quarantineKey: key,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: "d".repeat(64),
    rawExpiresAt: new Date(t.clock.now().getTime() + 7 * DAY),
    ...values,
  });
  const read = async () => {
    const [row] = await t.server.db.select().from(librarianInbox).where(eq(librarianInbox.id, id));
    return {
      status: row?.status,
      held: [row?.input, row?.note, row?.quarantineKey].some((value) => value !== null),
      file: (await t.server.deps.bucket.head(key)) !== null,
    };
  };
  return { id, read };
}

const run = (values: Partial<typeof librarianRuns.$inferInsert> = {}) => ({
  id: crypto.randomUUID(),
  orgId,
  wikiId,
  state: "succeeded",
  model: "none",
  configGeneration: 0,
  rateCard: { input: "1", output: "1" },
  owner: crypto.randomUUID(),
  fence: 1,
  leaseExpiresAt: t.clock.now(),
  deadline: t.clock.now(),
  month: t.clock.now().toISOString().slice(0, 7),
  cap: 0n,
  reserved: 0n,
  startedAt: t.clock.now(),
  finishedAt: t.clock.now(),
  ...values,
});

test("removing a person clears what they submitted, and only what hadn't ended is cancelled", async () => {
  const member = await makePerson(t, orgId, "member");
  const other = await makePerson(t, orgId, "member");
  const [ready, running, done, kept] = await Promise.all([
    submission(member.id, { status: "ready" }),
    submission(member.id, { status: "running" }),
    submission(member.id, { status: "done" }),
    submission(other.id, { status: "ready" }),
  ]);
  const removed = await t.api(`/api/people/${member.id}`, { method: "DELETE", cookie });
  expect(removed.status).toBe(200);
  expect(await ready.read()).toEqual({ status: "cancelled", held: false, file: false });
  expect(await running.read()).toEqual({ status: "cancelled", held: false, file: false });
  expect(await done.read()).toEqual({ status: "done", held: false, file: false });
  expect(await kept.read()).toEqual({ status: "ready", held: true, file: true });
});

test("when a file can't be deleted, everything is cancelled at once and the daily pass clears it", async () => {
  const member = await makePerson(t, orgId, "member");
  const rows = await Promise.all(
    ["queued", "extracting", "done"].map((status) => submission(member.id, { status })),
  );
  const { deps } = t.server;
  const bucket = Object.assign(Object.create(deps.bucket), {
    deletePrefix: () => Promise.reject(new Error("bucket down")),
  });
  await expect(purgeSubmittedSources({ ...deps, bucket }, orgId, member.id)).rejects.toThrow("bucket down");
  const states = () => Promise.all(rows.map((row) => row.read()));
  const statuses = ["cancelled", "cancelled", "done"];
  expect(await states()).toEqual(statuses.map((status) => ({ status, held: true, file: true })));
  // Due from the moment they were removed: the next pass runs later than that.
  const later = { now: () => new Date(t.clock.now().getTime() + 1000) };
  await retainLibrarian({ ...deps, clock: later });
  expect(await states()).toEqual(statuses.map((status) => ({ status, held: false, file: false })));
});

test("removing a person covers what their organization tokens submitted, and leaves a run's money alone", async () => {
  const admin = await makePerson(t, orgId, "admin");
  const adminCookie = await sessionFor(t, orgId, admin.id);
  const theirs = await orgToken(t, adminCookie);
  const others = await orgToken(t, cookie);
  const running = run({ state: "running", cap: 5n, reserved: 5n, finishedAt: null });
  await t.server.db.insert(librarianRuns).values(running);
  const [mine, kept] = await Promise.all([
    submission(theirs.id, { status: "running", runId: running.id }),
    submission(others.id, { status: "ready" }),
  ]);
  expect((await t.api(`/api/people/${admin.id}`, { method: "DELETE", cookie })).status).toBe(200);
  expect(await mine.read()).toEqual({ status: "cancelled", held: false, file: false });
  expect(await kept.read()).toEqual({ status: "ready", held: true, file: true });
  const [left] = await t.server.db.select().from(librarianRuns).where(eq(librarianRuns.id, running.id));
  expect(left).toMatchObject({ state: "running", reserved: 5n, fence: 1, finishedAt: null });
});

test("the daily pass clears submissions once they're due, and run details after 90 days", async () => {
  const person = crypto.randomUUID();
  const due = await submission(person, { rawExpiresAt: new Date(t.clock.now().getTime() - 1) });
  const fresh = await submission(person);
  const old = run({ finishedAt: new Date(t.clock.now().getTime() - 91 * DAY) });
  const recent = run();
  await t.server.db.insert(librarianRuns).values([old, recent]);
  for (const { id: runId } of [old, recent]) {
    const row = { id: crypto.randomUUID(), orgId, runId };
    await t.server.db.insert(librarianEvents).values({ ...row, code: "succeeded" });
    await t.server.db.insert(librarianAttempts).values({ ...row, state: "settled", ceiling: 0n });
    await t.server.db
      .insert(librarianReceipts)
      .values({ ...row, toolKey: crypto.randomUUID(), inputHash: "a", result: {} });
  }
  const month = t.clock.now().toISOString().slice(0, 7);
  await t.server.db.insert(librarianMonths).values([
    { orgId, month: "2020-01" },
    { orgId, month },
  ]);

  await retainLibrarian(t.server.deps);

  expect(await due.read()).toEqual({ status: "queued", held: false, file: false });
  expect(await fresh.read()).toEqual({ status: "queued", held: true, file: true });
  for (const table of [librarianEvents, librarianAttempts, librarianReceipts]) {
    expect((await t.server.db.select({ runId: table.runId }).from(table)).map((row) => row.runId)).toEqual([
      recent.id,
    ]);
  }
  // The runs stay: submissions and proposals refer to them.
  const runs = (await t.server.db.select({ id: librarianRuns.id }).from(librarianRuns)).map((row) => row.id);
  expect(runs).toContain(old.id);
  expect(runs).toContain(recent.id);
  expect((await t.server.db.select().from(librarianMonths)).map((row) => row.month)).toEqual([month]);
});

test("a source it imported can't be unarchived or published over", async () => {
  const row = await published(t, token, { slug: "imported" });
  const [version] = await t.server.db.select().from(versions).where(eq(versions.artifactId, row.id));
  if (!version) throw new Error("no version");
  const marker = Object.values(version.files)[0] as (typeof version.files)[string];
  await t.server.db
    .update(versions)
    .set({ files: { ...version.files, "__librarian_source.json": marker } })
    .where(eq(versions.id, version.id));
  expect(await code(await publish(t, token, { slug: "imported", title: "Changed" }))).toBe("read_only");
  const post = (path: string) => t.api(`/api/artifacts/${row.id}/${path}`, { method: "POST", bearer: token });
  expect((await post("archive")).status).toBe(200);
  expect(await code(await post("unarchive"))).toBe("read_only");
});

test("purging an artifact clears the librarian's references to it, and keeps the rows", async () => {
  const { id } = await published(t, token, { slug: "purged" });
  const made = run();
  await t.server.db.insert(librarianRuns).values(made);
  const source = await submission(crypto.randomUUID(), { sourceArtifactId: id });
  const proposal = crypto.randomUUID();
  await t.server.db.insert(librarianProposals).values({
    id: proposal,
    orgId,
    runId: made.id,
    wikiId,
    proposalKey: crypto.randomUUID(),
    title: "Page",
    summary: "",
    markdown: "# Page",
    sources: [],
    status: "created",
    createdArtifactId: id,
  });
  const deleted = await t.api(`/api/artifacts/${id}/delete`, { method: "POST", cookie });
  expect(deleted.status).toBe(200);
  expect((await t.api(`/api/artifacts/${id}`, { method: "DELETE", cookie })).status).toBe(200);
  expect(await t.server.db.select().from(artifacts).where(eq(artifacts.id, id))).toEqual([]);
  const [inbox] = await t.server.db.select().from(librarianInbox).where(eq(librarianInbox.id, source.id));
  expect(inbox).toMatchObject({ id: source.id, sourceArtifactId: null });
  const [kept] = await t.server.db
    .select()
    .from(librarianProposals)
    .where(eq(librarianProposals.id, proposal));
  expect(kept).toMatchObject({ id: proposal, createdArtifactId: null });
});

// Last: its pass runs eight days on, when every submission above is due too.
test("an upload nobody submitted goes after a week", async () => {
  const { deps } = t.server;
  const key = `librarian/${orgId}/${crypto.randomUUID()}/ticket.json`;
  await deps.bucket.put(key, "{}");
  await retainLibrarian(deps);
  expect(await deps.bucket.head(key)).not.toBeNull();
  await retainLibrarian({ ...deps, clock: { now: () => new Date(Date.now() + 8 * DAY) } });
  expect(await deps.bucket.head(key)).toBeNull();
});
