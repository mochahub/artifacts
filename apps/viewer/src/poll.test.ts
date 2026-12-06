import { afterEach, expect, mock, test } from "bun:test";
import { pollState } from "./poll.ts";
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
