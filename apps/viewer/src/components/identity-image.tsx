import { meta } from "../session.ts";

/** Keep the mark or initial behind the picture so a missing image has a fallback. */
export function IdentityPhoto({ url }: { url?: string }) {
  return url ? (
    <img
      class="identity-photo"
      key={url}
      src={url}
      alt=""
      onLoad={(event) => {
        event.currentTarget.dataset.ready = "";
      }}
      onError={(event) => {
        event.currentTarget.hidden = true;
      }}
    />
  ) : null;
}

export function OrgLogo() {
  return (
    <span class="logo" aria-hidden="true">
      <IdentityPhoto url={meta.value?.logoUrl} />
    </span>
  );
}
