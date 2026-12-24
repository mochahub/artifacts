import { afterEach, expect, mock, test } from "bun:test";
import { fetchAhead, isAhead, pollState, recall } from "./poll.ts";
import { identityEpoch, invalidateIdentity, me } from "./session.ts";

const path = "/api/test-answer";
const current = () => true;
const poll = (remember = true) => pollState<{ title: string }>(path, identityEpoch.peek(), remember);
const fetchBefore = globalThis.fetch;
const reply = (title: string) => Response.json({ title });

afterEach(() => {
  globalThis.fetch = fetchBefore;
  me.value = null;
  invalidateIdentity();
});

test("a change of account drops both remembered and in-flight answers", async () => {
  me.value = { id: "first", role: "member", name: "First", email: "first@example.test" };
  const late = Promise.withResolvers<Response>();
  globalThis.fetch = mock(() => Promise.resolve(reply("First account")))
    .mockImplementationOnce(() => Promise.resolve(reply("First account")))
    .mockImplementationOnce(() => late.promise) as unknown as typeof fetch;
  const first = poll();
  await first.refresh(path, current);
  expect(poll().data.value).toEqual({ title: "First account" });

  const pending = first.refresh(path, current);
  me.value = { id: "second", role: "member", name: "Second", email: "second@example.test" };
  expect(poll().data.value).toBeNull();
  late.resolve(reply("Late answer"));
  await pending;
  expect(first.data.value).toEqual({ title: "First account" });
  expect(poll().data.value).toBeNull();
});

test.each([401, 403, 404, 410])("a %i reply clears both mounted and remembered data", async (status) => {
  globalThis.fetch = mock(() => Promise.resolve(new Response("", { status }))).mockImplementationOnce(() =>
    Promise.resolve(reply("Previously available")),
  ) as unknown as typeof fetch;
  const state = poll();
  await state.refresh(path, current);
  expect(poll().data.value).toEqual({ title: "Previously available" });
  await state.refresh(path, current);
  expect(state.data.value).toBeNull();
  expect(state.error.value?.status).toBe(status);
  expect(poll().data.value).toBeNull();
});

test("a denial still evicts the address after its poll unmounts", async () => {
  const late = Promise.withResolvers<Response>();
  globalThis.fetch = mock(() => late.promise).mockImplementationOnce(() =>
    Promise.resolve(reply("Cached until denied")),
  ) as unknown as typeof fetch;
  const state = poll();
  await state.refresh(path, current);
  let mounted = true;
  const pending = state.refresh(path, () => mounted);
  mounted = false;
  late.resolve(new Response(null, { status: 403 }));
  await pending;
  expect(poll().data.value).toBeNull();
});

test("fresh-only polls neither read nor write remembered answers", async () => {
  const fetchMock = mock(() => Promise.resolve(reply("Fresh answer"))).mockImplementationOnce(() =>
    Promise.resolve(reply("Earlier answer")),
  );
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  await poll().refresh(path, current);
  const freshOnly = poll(false);
  expect(freshOnly.data.value).toBeNull();
  await freshOnly.refresh(path, current);
  expect(fetchMock).toHaveBeenLastCalledWith(path, { cache: "no-cache" });
  expect(freshOnly.data.value).toEqual({ title: "Fresh answer" });
  expect(poll().data.value).toEqual({ title: "Earlier answer" });
});

test("a fresh revalidation can replace the answer remembered by other readers", async () => {
  globalThis.fetch = mock(() => Promise.resolve(reply("New page"))).mockImplementationOnce(() =>
    Promise.resolve(reply("Removed page")),
  ) as unknown as typeof fetch;
  await poll().refresh(path, current);
  const fresh = pollState<{ title: string }>(path, identityEpoch.peek(), true, true);
  expect(fresh.data.value).toBeNull();
  expect(fresh.loading(path)).toBe(true);
  await fresh.refresh(path, current);
  expect(poll().data.value).toEqual({ title: "New page" });
});

test("what is fetched ahead is there for the page that opens, once", async () => {
  globalThis.fetch = mock(() => Promise.resolve(reply("Next page"))) as unknown as typeof fetch;
  expect(isAhead(path)).toBe(false);
  expect(await fetchAhead(path)).toEqual({ title: "Next page" });
  expect(isAhead(path)).toBe(true);
  expect(poll().data.value).toEqual({ title: "Next page" });
  expect(poll().loading(path)).toBe(false);
  // An answer asked for since is no longer ahead of anything.
  await poll().refresh(path, current);
  expect(isAhead(path)).toBe(false);
});

test("a fetch ahead that fails keeps nothing and says nothing", async () => {
  globalThis.fetch = mock(() => Promise.reject(new Error("offline"))) as unknown as typeof fetch;
  expect(await fetchAhead(path)).toBeNull();
  expect(isAhead(path)).toBe(false);
  expect(recall(path)).toBeUndefined();
});

test("a page's words are kept as they came", async () => {
  globalThis.fetch = mock(() => Promise.resolve(new Response("<p>12</p>"))) as unknown as typeof fetch;
  expect(await fetchAhead<string>(path, { text: true })).toBe("<p>12</p>");
  expect(recall<string>(path)).toBe("<p>12</p>");
});

test("an address that fails doesn't show the answer of the one before", async () => {
  const state = poll();
  globalThis.fetch = mock(() => Promise.resolve(reply("The one before"))) as unknown as typeof fetch;
  await state.refresh(path, current);
  globalThis.fetch = mock(() => Promise.reject(new Error("offline"))) as unknown as typeof fetch;
  // Its own answer stays when it can't be asked again.
  await state.refresh(path, current);
  expect(state.data.value).toEqual({ title: "The one before" });
  state.start(`${path}/next`);
  await state.refresh(`${path}/next`, current);
  expect(state.data.value).toBeNull();
  expect(state.error.value?.code).toBe("network");
});
