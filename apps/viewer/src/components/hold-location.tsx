import type { ComponentChildren } from "preact";
import { useLayoutEffect, useMemo, useReducer, useRef } from "preact/hooks";
import { LocationProvider, useLocation } from "preact-iso";
import { PageView } from "../routes/artifact.tsx";
import { held } from "../routes/held.ts";
import type { Landing } from "../routes/prepare.ts";
import { showOpening, stopOpening, withinReason } from "./opening.ts";
import { placeOf, samePlace } from "./place.ts";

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
  /** Where the press being waited for goes. */
  const going = useRef<string | null>(null);
  // The page that is up keeps its links, so the same one can be pressed again: a browser goes there once.
  // The router listens on the window as well, but after this: a parent's effects run after its children's.
  useLayoutEffect(() => {
    const again = (event: MouseEvent) => {
      if (going.current === null || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const link = event.composedPath().find((el) => el instanceof HTMLAnchorElement);
      if (!link || link.target || link.href !== location.origin + going.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    addEventListener("click", again);
    return () => removeEventListener("click", again);
  }, []);

  useMemo(() => {
    if (asked.current === next) return;
    asked.current = next;
    const latest = onward.current;
    pushed.current = latest ? pushed.current : !!next.wasPush;
    onward.current = false;
    const land = (landing: Landing | null) => {
      stopOpening();
      going.current = null;
      if (landing?.held) held.value = landing.held;
      shown.current = { ...next, wasPush: pushed.current } as typeof next;
    };
    const goOn = (to: string) => {
      onward.current = true;
      // The query and the fragment go along, so edit links and anchors land on the chosen page.
      next.route(`${to}${location.search}${location.hash}`, true);
    };
    const place = placeOf(next.path, next.query);
    const from = placeOf(shown.current.path, shown.current.query);
    if (!place || samePlace(place, from)) return land(null);

    const fetched = (ready: NonNullable<typeof prepare>) =>
      ready(place, from, { recheck: pushed.current, latest });
    const landing = prepare ? fetched(prepare) : loadPrepare().then(fetched);
    // One that leads on goes the long way round: the address can't change again while this is drawn.
    if (!(landing instanceof Promise) && !landing.to) return land(landing);
    if (!latest) going.current = next.url;
    const work = withinReason(Promise.resolve(landing)).catch(() => null);
    showOpening(work);
    work.then((landing) => {
      if (asked.current !== next) return;
      if (landing?.to) return goOn(landing.to);
      land(landing);
      draw(0);
    });
  }, [next]);

  return <LocationProvider.ctx.Provider value={shown.current}>{children}</LocationProvider.ctx.Provider>;
}
