import type { ComponentType } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import { LoadFailed, PlaceholderPage } from "./placeholder.tsx";

/**
 * A view in a chunk of its own, with the page's placeholder in its place until that arrives. The router's
 * `lazy` would hold back everything around the view too, the bar with it. And it can't be paired with
 * `Suspense`: a chunk that never comes is thrown again the moment it fails, for ever, and the tab freezes.
 */
export function lazyView<P extends object>(load: () => Promise<ComponentType<P>>) {
  let View: ComponentType<P> | null = null;
  return function LazyView(props: P) {
    const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
    useLayoutEffect(() => {
      if (View) return;
      let current = true;
      load().then(
        (view) => {
          View = view;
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
    if (state !== "failed") return <PlaceholderPage />;
    return (
      <main class="screen">
        {/* A new version of the viewer names its chunks anew, so only the whole page can ask again. */}
        <LoadFailed retry={() => location.reload()} />
      </main>
    );
  };
}
