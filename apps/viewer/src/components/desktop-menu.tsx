import type { ComponentChildren, TargetedKeyboardEvent } from "preact";
import { createPortal } from "preact/compat";
import { useLayoutEffect, useRef } from "preact/hooks";
import "./desktop-menu.css";

export function DesktopMenu({
  anchor,
  title,
  version,
  onClose,
  children,
}: {
  anchor: HTMLButtonElement;
  title: string;
  version: number;
  onClose(): void;
  children: ComponentChildren;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const items = () => [
    ...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? []),
  ];

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    function position() {
      const { top, right } = anchor.getBoundingClientRect();
      menu?.style.setProperty("--anchor-bottom", `${innerHeight - top + 6}px`);
      menu?.style.setProperty("--anchor-right", `${Math.max(8, innerWidth - right)}px`);
    }
    position();
    addEventListener("resize", position);
    anchor.setAttribute("aria-expanded", "true");
    items()[0]?.focus();
    return () => {
      removeEventListener("resize", position);
      anchor.setAttribute("aria-expanded", "false");
      if (anchor.isConnected) anchor.focus({ preventScroll: true });
    };
  }, [anchor]);

  function onKeyDown(event: TargetedKeyboardEvent<HTMLDivElement>) {
    const menuItems = items();
    const index = menuItems.indexOf(document.activeElement as HTMLElement);
    switch (event.key) {
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      case "Tab":
        anchor.focus();
        onClose();
        return;
      case "ArrowDown":
        menuItems[(index + 1) % menuItems.length]?.focus();
        break;
      case "ArrowUp":
        menuItems[(index + menuItems.length - 1) % menuItems.length]?.focus();
        break;
      case "Home":
        menuItems[0]?.focus();
        break;
      case "End":
        menuItems.at(-1)?.focus();
        break;
      case " ":
        if (event.target instanceof HTMLAnchorElement) {
          event.target.click();
          break;
        }
        return;
      default:
        return;
    }
    event.preventDefault();
  }

  return createPortal(
    <>
      <div class="desktop-menu-dismiss" onClick={onClose} aria-hidden="true" />
      <div ref={ref} class="desktop-menu" role="menu" aria-label={title} onKeyDown={onKeyDown}>
        <div class="desktop-menu-header" aria-hidden="true">
          <strong title={title}>{title}</strong>
          <span class="desktop-menu-version">v{version}</span>
        </div>
        {children}
      </div>
    </>,
    document.body,
  );
}
