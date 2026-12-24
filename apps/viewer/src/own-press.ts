/**
 * When the viewer itself was last pressed. The browser's count of presses is the whole tab's, and only
 * the viewer can tell its own from one inside a frame: nothing in a frame reaches these listeners. Loaded
 * with the first script, so the press that opened the page counts as well.
 */
let last = Number.NEGATIVE_INFINITY;
if (typeof document !== "undefined")
  for (const type of ["pointerdown", "pointerup", "keydown"] as const)
    document.addEventListener(
      type,
      () => {
        last = performance.now();
      },
      { capture: true, passive: true },
    );

export const ownPress = () => last;
