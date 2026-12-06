import type { ShareLinkPreview } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { useLocation, useRoute } from "preact-iso";
import { post } from "../api.ts";
import { artifactHref } from "../paths.ts";
import { invalidateIdentity } from "../session.ts";

/** Redeem the link in this browser, then use the item's regular viewer. */
export function GuestLanding() {
  const { params } = useRoute();
  const { route } = useLocation();
  const gone = useSignal(false);
  const token = encodeURIComponent(params.token ?? "");

  useEffect(() => {
    let active = true;
    post<{ artifact: Pick<ShareLinkPreview["artifact"], "project" | "slug"> }>(`/api/s/${token}/guest`)
      .then(({ artifact }) => {
        invalidateIdentity();
        if (active) route(artifactHref(artifact), true);
      })
      .catch(() => {
        if (active) gone.value = true;
      });
    return () => {
      active = false;
    };
  }, [token]);

  if (!gone.value) return null;
  return (
    <main class="screen">
      <h1 class="h1 m">This link no longer works</h1>
      <p class="sub">Ask whoever sent it for a new one.</p>
    </main>
  );
}
