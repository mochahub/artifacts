import { useLayoutEffect, useRef } from "preact/hooks";

const TYPING = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export type CommentKeyEvent = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  repeat: boolean;
  isComposing?: boolean;
  target: unknown;
};

/** Pure decision for the `C` / `Escape` comment shortcut so it can be unit-tested without a DOM. */
export function commentKeyAction(
  event: CommentKeyEvent,
  { enabled, active, modalOpen }: { enabled: boolean; active: boolean; modalOpen: boolean },
): "start" | "cancel" | null {
  if (event.defaultPrevented || event.repeat || event.isComposing) return null;
  if (active && event.key === "Escape") return "cancel";
  if (!enabled || modalOpen) return null;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  if (event.key !== "c" && event.key !== "C") return null;
  const target = event.target as { tagName?: string; isContentEditable?: boolean } | null;
  if (target?.isContentEditable || (target?.tagName && TYPING.has(target.tagName))) return null;
  return active ? "cancel" : "start";
}

export const isModalOpen = () =>
  Boolean(document.querySelector('[role="dialog"], [role="menu"], dialog[open]'));

/** Pressing `C` starts or toggles comment mode on desktop; `Escape` cancels it. */
export function useCommentShortcut({
  enabled,
  active,
  onStart,
  onCancel,
}: {
  enabled: boolean;
  active: boolean;
  onStart(): void;
  onCancel(): void;
}) {
  const handlers = useRef({ onStart, onCancel });
  handlers.current = { onStart, onCancel };

  // Before paint, so a key pressed the moment a sheet closes still counts.
  useLayoutEffect(() => {
    if (!enabled && !active) return;
    const onKey = (event: KeyboardEvent) => {
      const action = commentKeyAction(event, { enabled, active, modalOpen: isModalOpen() });
      if (!action) return;
      event.preventDefault();
      if (action === "start") handlers.current.onStart();
      else handlers.current.onCancel();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [enabled, active]);
}
