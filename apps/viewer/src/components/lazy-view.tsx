import type { ComponentType } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import { CodeFailed } from "./or-failed.tsx";
import { PlaceholderPage } from "./placeholder.tsx";

const PageFailed = () => (
  <main class="screen">
    <CodeFailed />
  </main>
);

/**
 * A view in a chunk of its own, with the page's placeholder in its place until that arrives. The router's
 * `lazy` would hold back everything around the view too, the bar with it. And it can't be paired with
 * `Suspense`: a chunk that never comes is thrown again the moment it fails, for ever, and the tab freezes.
 */
export function lazyView<P extends object>(
  load: () => Promise<ComponentType<P>>,
  {
    Waiting = PlaceholderPage,
    Failed = PageFailed,
  }: { Waiting?: ComponentType<P>; Failed?: ComponentType<P> } = {},
) {
  let View: ComponentType<P> | null = null;
  const preload = () =>
    load().then((view) => {
      View = view;
    });
  function LazyView(props: P) {
    const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
    useLayoutEffect(() => {
      if (View) return;
      let current = true;
      preload().then(
        () => {
          if (current) setState("ready");
        },
        () => {
          if (current) setState("failed");
        },
      );
      return () => {
        current = false;
      };
    }, []);
    if (View) return <View {...props} />;
    return state === "failed" ? <Failed {...props} /> : <Waiting {...props} />;
  }
  /** Fetched ahead, the view is drawn at once when its turn comes (routes/prepare.ts). */
  return Object.assign(LazyView, { preload, ready: () => View !== null });
}
