import { MessageCircle } from "lucide-preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { type Lines, placeSelectionButton } from "./selection.ts";

/** Comment, beside the text someone selected (placeSelectionButton says where). */
export function SelectionButton({ first, last, onClick }: Lines & { onClick(): void }) {
  const button = useRef<HTMLButtonElement>(null);
  // Scrolled off the screen: nothing to point at.
  const hidden = last.top + last.height < 0 || first.top > innerHeight;
  useLayoutEffect(() => {
    const el = button.current;
    if (!el) return;
    const place = placeSelectionButton(
      { first, last },
      { width: el.offsetWidth, height: el.offsetHeight },
      { width: innerWidth, touch: matchMedia("(pointer: coarse)").matches },
    );
    el.dataset.place = place.above ? "above" : "below";
    el.style.left = `${place.left}px`;
    // A long selection can end below the screen. This keeps the button on it, above the corner controls.
    el.style.top = place.above
      ? `${place.top}px`
      : `min(${place.top}px, calc(100dvh - env(safe-area-inset-bottom) - 138px))`;
  });
  if (hidden) return null;
  return (
    <button ref={button} type="button" class="btn mark selbtn" onClick={onClick}>
      <MessageCircle />
      Comment
    </button>
  );
}
