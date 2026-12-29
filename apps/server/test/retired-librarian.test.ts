import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  librarianAttempts,
  librarianConfig,
  librarianEvents,
  librarianInbox,
  librarianMonths,
  librarianReceipts,
  librarianRuns,
  projects,
  versions,
} from "../src/db/schema.ts";
import { retainLibrarian } from "../src/jobs/retired-librarian.ts";
import { claim, code, OWNER, signIn, startTestServer, type TestServer } from "./helpers.ts";
import { makePerson, publish, published } from "./publish-helper.ts";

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
  expect(await t.server.db.select({ id: librarianRuns.id }).from(librarianRuns)).toHaveLength(2);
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
