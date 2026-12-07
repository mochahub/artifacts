import { expect, test } from "bun:test";
import { type CommentKeyEvent, commentKeyAction } from "./shortcut.ts";

const key = (overrides: Partial<CommentKeyEvent> = {}): CommentKeyEvent => ({
  key: "c",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  defaultPrevented: false,
  repeat: false,
  isComposing: false,
  target: { tagName: "BODY" },
  ...overrides,
});

test("bare c starts commenting and toggles off when already active", () => {
  expect(commentKeyAction(key(), { enabled: true, active: false, modalOpen: false })).toBe("start");
  expect(commentKeyAction(key(), { enabled: true, active: true, modalOpen: false })).toBe("cancel");
  expect(commentKeyAction(key({ key: "Escape" }), { enabled: true, active: true, modalOpen: false })).toBe(
    "cancel",
  );
});

test("ignores modifiers, typing targets, open modals and disabled states", () => {
  expect(
    commentKeyAction(key({ metaKey: true }), { enabled: true, active: false, modalOpen: false }),
  ).toBeNull();
  expect(
    commentKeyAction(key({ ctrlKey: true }), { enabled: true, active: false, modalOpen: false }),
  ).toBeNull();
  expect(
    commentKeyAction(key({ altKey: true }), { enabled: true, active: false, modalOpen: false }),
  ).toBeNull();
  expect(
    commentKeyAction(key({ shiftKey: true }), { enabled: true, active: false, modalOpen: false }),
  ).toBeNull();
  expect(
    commentKeyAction(key({ target: { tagName: "TEXTAREA" } }), {
      enabled: true,
      active: false,
      modalOpen: false,
    }),
  ).toBeNull();
  expect(
    commentKeyAction(key({ target: { tagName: "DIV", isContentEditable: true } }), {
      enabled: true,
      active: false,
      modalOpen: false,
    }),
  ).toBeNull();
  expect(commentKeyAction(key(), { enabled: true, active: false, modalOpen: true })).toBeNull();
  expect(commentKeyAction(key(), { enabled: false, active: false, modalOpen: false })).toBeNull();
  expect(
    commentKeyAction(key({ repeat: true }), { enabled: true, active: false, modalOpen: false }),
  ).toBeNull();
});
