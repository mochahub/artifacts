import { MessageCircle } from "lucide-preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { type Lines, type PageEdges, placeSelectionButton } from "./selection.ts";

/** The bar is as wide as the page and ends where it starts (components/artifact-shell.tsx). */
function pageEdges(): PageEdges {
  const bar = document.querySelector(".viewer-bar")?.getBoundingClientRect();
  return { left: bar?.left ?? 0, top: bar?.bottom ?? 0, right: bar?.right ?? innerWidth };
}

/** Comment, beside the text someone selected (placeSelectionButton says where). */
export function SelectionButton({ first, last, onClick }: Lines & { onClick(): void }) {
  const button = useRef<HTMLButtonElement>(null);
  const page = pageEdges();
  // Scrolled off the screen: nothing to point at.
  const hidden = last.top + last.height < page.top || first.top > innerHeight;
  useLayoutEffect(() => {
    const el = button.current;
    if (!el) return;
    const place = placeSelectionButton(
      { first, last },
      { width: el.offsetWidth, height: el.offsetHeight },
      { page, touch: matchMedia("(pointer: coarse)").matches },
    );
    el.dataset.place = place.above ? "above" : "below";
    el.style.left = `${place.left}px`;
    // A long selection can end below the screen. This keeps the button on it, above the Edit key.
    el.style.top = place.above
      ? `${place.top}px`
      : `min(${place.top}px, calc(100dvh - env(safe-area-inset-bottom) - 110px))`;
  });
  if (hidden) return null;
  return (
    <button ref={button} type="button" class="btn mark selbtn" onClick={onClick}>
      <MessageCircle />
      Comment
    </button>
  );
}
