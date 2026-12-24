import type { ShareLinkPreview } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { useLocation, useRoute } from "preact-iso";
import { isMissing, post } from "../api.ts";
import { LoadFailed, PlaceholderPage } from "../components/placeholder.tsx";
import { artifactHref } from "../paths.ts";
import { invalidateIdentity } from "../session.ts";

/** Redeem the link in this browser, then use the item's regular viewer. */
export function GuestLanding() {
  const { params } = useRoute();
  const { route } = useLocation();
  const gone = useSignal(false);
  const failed = useSignal(false);
  const attempt = useSignal(0);
  const token = encodeURIComponent(params.token ?? "");

  useEffect(() => {
    let active = true;
    failed.value = false;
    post<{ artifact: Pick<ShareLinkPreview["artifact"], "project" | "slug"> }>(`/api/s/${token}/guest`)
      .then(({ artifact }) => {
        invalidateIdentity();
        if (active) route(artifactHref(artifact), true);
      })
      .catch((failure) => {
        if (!active) return;
        if (isMissing(failure)) gone.value = true;
        else failed.value = true;
      });
    return () => {
      active = false;
    };
  }, [token, attempt.value]);

  if (failed.value)
    return (
      <main class="screen">
        <LoadFailed
          retry={() => {
            attempt.value += 1;
          }}
        />
      </main>
    );
  // The shape the artifact has while it opens, so arriving is one wait and not a blank one before it.
  if (!gone.value) return <PlaceholderPage />;
  return (
    <main class="screen">
      <h1 class="h1 m">This link no longer works</h1>
      <p class="sub">Ask whoever sent it for a new one.</p>
    </main>
  );
}
