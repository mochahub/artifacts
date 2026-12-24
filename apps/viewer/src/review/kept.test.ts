import { afterEach, beforeEach, expect, test } from "bun:test";
import { forgetDrafts } from "../editing/forget.ts";
import { me } from "../session.ts";
import { keptKey, keptText } from "./kept.ts";

const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const methods = {
  getItem(this: Record<string, string>, key: string) {
    return Object.hasOwn(this, key) ? this[key] : null;
  },
  setItem(this: Record<string, string>, key: string, value: string) {
    this[key] = value;
  },
  removeItem(this: Record<string, string>, key: string) {
    delete this[key];
  },
};
beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: Object.create(methods) });
});
afterEach(() => {
  me.value = null;
  if (before) Object.defineProperty(globalThis, "localStorage", before);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

test("a half-written comment is there the next time its page's box opens, and gone once posted", () => {
  const key = keptKey("artifact/plan");
  const first = keptText(key);
  first.text.value = "Could the timer";
  first.stop();
  const again = keptText(key);
  expect(again.text.value).toBe("Could the timer");
  expect(keptText(keptKey("artifact/mocks")).text.value).toBe("");
  again.text.value = "";
  expect(Object.keys(localStorage)).toEqual([]);
});

test("someone else on the same device never sees it", () => {
  me.value = { id: "first", role: "member", name: "First", email: "first@example.test" };
  keptText(keptKey("artifact/plan")).text.value = "For my eyes";
  me.value = { id: "second", role: "member", name: "Second", email: "second@example.test" };
  expect(keptText(keptKey("artifact/plan")).text.value).toBe("");
  me.value = null;
  expect(keptText(keptKey("artifact/plan")).text.value).toBe("");
});

test("signing out forgets it, with what the editor kept, and leaves the reading settings", async () => {
  keptText(keptKey("artifact/plan")).text.value = "Unsent";
  localStorage.setItem("artifacts.edit.key", "author");
  localStorage.setItem("artifacts.theme", "dark");
  await forgetDrafts();
  expect(Object.keys(localStorage)).toEqual(["artifacts.theme"]);
});
