import type { ComponentType } from "preact";
import { me } from "../session.ts";
import { LoadFailed } from "./placeholder.tsx";
import { Shell } from "./shell.tsx";

/** Code that didn't come. A deploy names every chunk anew, so only the whole page can ask again. */
export const CodeFailed = () => <LoadFailed retry={() => location.reload()} />;

/** The same for a whole route: Home and the tabs stay, so it is never a dead end. */
export const RouteFailed = () =>
  me.value ? (
    <Shell>
      <CodeFailed />
    </Shell>
  ) : (
    <main class="screen">
      <CodeFailed />
    </main>
  );

/**
 * What to give preact-iso's `lazy`, which has no failure path: a chunk that never came left the page
 * before on screen under the new address. `Failed` stands in for the view and gets the same props.
 */
export const orFailed =
  <P,>(load: () => Promise<ComponentType<P>>, Failed: ComponentType<P>) =>
  (): Promise<ComponentType<P>> =>
    load().catch(() => Failed);
