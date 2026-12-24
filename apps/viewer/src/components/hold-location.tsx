import type { ComponentChildren } from "preact";
import { useMemo, useReducer, useRef } from "preact/hooks";
import { LocationProvider, useLocation } from "preact-iso";
import { PageView } from "../routes/artifact.tsx";
import { showOpening, stopOpening } from "./opening.ts";
import { placeOf, samePlace } from "./place.ts";

/** After this long the next page may as well show that it is waiting. */
const LONGEST_MS = 8_000;

// What fetches a page ahead comes with the page's own code, so the first screen doesn't carry it.
let prepare: typeof import("../routes/page.tsx").prepare | null = null;
const loadPrepare = () =>
  Promise.all([import("../routes/page.tsx"), PageView.preload()]).then(([module]) => {
    prepare = module.prepare;
    return module.prepare;
  });

/**
 * Keeps the screen that is up until an artifact's page can be drawn whole. The address changes at the
 * press, as in any browser; the screens below hear of it when the page's text, pictures and code are here
 * (routes/prepare.ts), so a move shows one page and then the next, with nothing in between. What is
 * already here is drawn at once, and what fails to come is the next page's to say.
 */
export function HoldLocation({ children }: { children: ComponentChildren }) {
  const next = useLocation() as ReturnType<typeof useLocation> & { wasPush?: boolean };
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const shown = useRef(next);
  const asked = useRef(next);
  // A press can lead through an artifact's own address to one of its pages: still a press, for the
  // router, which starts a pressed page at its top.
  const pushed = useRef(false);
  const onward = useRef(false);

  useMemo(() => {
    if (asked.current === next) return;
    asked.current = next;
    pushed.current = onward.current ? pushed.current : !!next.wasPush;
    onward.current = false;
    const land = () => {
      stopOpening();
      shown.current = { ...next, wasPush: pushed.current } as typeof next;
    };
    const place = placeOf(next.path, next.query);
    const from = placeOf(shown.current.path, shown.current.query);
    if (!place || samePlace(place, from)) return land();

    const fetched = (ready: NonNullable<typeof prepare>) => ready(place, from, { recheck: pushed.current });
    const waiting = prepare ? fetched(prepare) : loadPrepare().then(fetched);
    if (!waiting) return land();
    let over = false;
    const settle = (to: string | null) => {
      if (over || asked.current !== next) return;
      over = true;
      if (to) {
        onward.current = true;
        // The query and the fragment go along, so edit links and anchors land on the chosen page.
        next.route(`${to}${location.search}${location.hash}`, true);
      } else {
        land();
        draw(0);
      }
    };
    showOpening(waiting);
    waiting.then(settle, () => settle(null));
    setTimeout(() => settle(null), LONGEST_MS);
  }, [next]);

  return <LocationProvider.ctx.Provider value={shown.current}>{children}</LocationProvider.ctx.Provider>;
}
