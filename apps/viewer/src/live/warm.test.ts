import { afterEach, expect, mock, test } from "bun:test";
import { invalidateIdentity, me } from "../session.ts";
import { askBase, baseFor, dropBase, warmFrame } from "./warm.ts";

const fetchBefore = globalThis.fetch;
const answer = () =>
  Response.json({
    base: "https://content.test/t/one/",
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
const serve = () => {
  const asked = mock(() => Promise.resolve(answer()));
  globalThis.fetch = asked as unknown as typeof fetch;
  return asked;
};

afterEach(() => {
  globalThis.fetch = fetchBefore;
  me.value = null;
  invalidateIdentity();
});

test("an address asked for ahead is the one the frame opens under, and goes with it", async () => {
  const asked = serve();
  await warmFrame("one", 2);
  expect(warmFrame("one", 2)).toBeNull();
  expect(asked).toHaveBeenCalledTimes(1);
  expect(baseFor("one", 3)).toBeNull();
  expect(baseFor("two", 2)).toBeNull();
  const base = baseFor("one", 2);
  expect(base).not.toBeNull();
  dropBase(base);
  expect(baseFor("one", 2)).toBeNull();
});

test("a frame that goes leaves alone the address asked for since", async () => {
  serve();
  const old = await askBase("one", 1);
  await askBase("one", 2);
  dropBase(old);
  expect(baseFor("one", 2)).not.toBeNull();
});

test("a change of account drops it, and one still on its way isn't kept", async () => {
  me.value = { id: "first", role: "member", name: "First", email: "first@example.test" };
  serve();
  await askBase("one", 1);
  me.value = { id: "second", role: "member", name: "Second", email: "second@example.test" };
  expect(baseFor("one", 1)).toBeNull();
  const late = Promise.withResolvers<Response>();
  globalThis.fetch = mock(() => late.promise) as unknown as typeof fetch;
  const pending = askBase("one", 1);
  me.value = null;
  late.resolve(answer());
  await pending;
  expect(baseFor("one", 1)).toBeNull();
});
