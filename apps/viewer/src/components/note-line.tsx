import type { ComponentChildren } from "preact";
import { createPortal } from "preact/compat";
import { useLayoutEffect, useRef } from "preact/hooks";
import { noteSlot, type PageNote } from "./page-note.ts";

/**
 * The line under the bar, from what this page is. It takes its room once, and what is being read stays
 * where it was on screen: at the top of an article that room comes out of the space above the words.
 */
export function Note({
  note,
  page,
  children,
}: {
  note: PageNote | null;
  page: string | null;
  children?: ComponentChildren;
}) {
  const was = useRef({ page, shown: !!note });
  const shown = !!note;
  useLayoutEffect(() => {
    const { page: before, shown: did } = was.current;
    was.current = { page, shown };
    if (!page || before !== page || did === shown) return;
    const root = document.documentElement;
    const height = 44;
    // Browsers that hold the reader's place by themselves would count it twice.
    root.style.overflowAnchor = "none";
    scrollBy(0, shown ? height : -height);
    const letGo = () => {
      root.style.overflowAnchor = "";
    };
    const timer = setTimeout(letGo, 100);
    return () => {
      clearTimeout(timer);
      letGo();
    };
  }, [page, shown]);
  if (!note || !noteSlot.value) return null;
  return createPortal(
    <>
      <span>
        {note.text}
        {note.aside && <span class="aside"> {note.aside}</span>}
      </span>
      {children}
    </>,
    noteSlot.value,
  );
}
