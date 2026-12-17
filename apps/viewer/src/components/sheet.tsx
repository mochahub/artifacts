import { X } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { createPortal } from "preact/compat";
import { useLayoutEffect, useRef } from "preact/hooks";
import { useDesktop } from "./desktop.ts";

export function Sheet({
  title,
  subtitle,
  onClose,
  children,
  extra,
  className,
  side,
}: {
  title: string;
  /** Where the sheet's subject lives, under the title: a page or a frame. */
  subtitle?: string;
  onClose(): void;
  children: ComponentChildren;
  extra?: ComponentChildren;
  className?: string;
  /** On desktop, dock to the window's right edge beside the page, which stays usable, instead of a centered modal. */
  side?: boolean;
}) {
  const desktop = useDesktop();
  const docked = desktop && side;
  const sheet = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  // On touch, the sheet captures Escape as soon as it appears.
  useLayoutEffect(() => {
    if (desktop && !docked) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [desktop, docked, onClose]);
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (modal) {
      modal.showModal();
      return () => modal.close();
    }
    const opener = document.activeElement as HTMLElement | null;
    if (sheet.current && !sheet.current.contains(document.activeElement)) {
      sheet.current.focus({ preventScroll: true });
    }
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [desktop, docked]);

  const classes = className ? `sheet ${className}` : "sheet";
  const content = (
    <>
      {!desktop && <div class="grabber" />}
      <div class="shead">
        <div class="t">
          {title}
          {subtitle && <span class="fn">{subtitle}</span>}
        </div>
        {extra}
        <button type="button" class="x" aria-label="Close" onClick={onClose}>
          <X />
        </button>
      </div>
      {children}
    </>
  );

  if (docked) {
    return createPortal(
      <div class={`${classes} side-sheet`} role="dialog" aria-label={title} tabIndex={-1} ref={sheet}>
        {content}
      </div>,
      document.body,
    );
  }

  if (desktop) {
    return createPortal(
      // biome-ignore lint/a11y/useKeyWithClickEvents: Escape triggers the native dialog's cancel event.
      <dialog
        class={`${classes} desktop-dialog`}
        aria-label={title}
        ref={dialog}
        onCancel={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          onClose();
        }}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const { top, right, bottom, left } = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < left ||
            event.clientX > right ||
            event.clientY < top ||
            event.clientY > bottom
          ) {
            onClose();
          }
        }}
      >
        {content}
      </dialog>,
      document.body,
    );
  }

  return (
    <>
      <div class="dim" onClick={onClose} aria-hidden="true" />
      <div class={classes} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={sheet}>
        {content}
      </div>
    </>
  );
}
