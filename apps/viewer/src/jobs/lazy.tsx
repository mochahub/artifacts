import { lazyView } from "../components/lazy-view.tsx";
import { CodeFailed } from "../components/or-failed.tsx";
import { Sheet } from "../components/sheet.tsx";
import type { BannerProps, DelegateProps } from "./delegate.tsx";

/** The Delegate sheet and banner, in one chunk both editors fetch when they need it (17, "Viewer"). */
const load = () => import("./delegate.tsx");
export const DelegateSheet = lazyView<DelegateProps>(() => load().then((m) => m.DelegateSheet), {
  Waiting: () => null,
  Failed: ({ onClose }) => (
    <Sheet title="Delegate" onClose={onClose}>
      <CodeFailed />
    </Sheet>
  ),
});
export const JobBanner = lazyView<BannerProps>(() => load().then((m) => m.JobBanner), {
  Waiting: () => null,
  Failed: () => null,
});
