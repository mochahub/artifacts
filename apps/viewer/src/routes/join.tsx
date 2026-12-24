import type { InvitePreview, PersonResponse } from "@artifacts/schema";
import { INVITE_DAYS, PASSWORD_MIN } from "@artifacts/schema/constants";
import { useSignal } from "@preact/signals";
import { ScanFace } from "lucide-preact";
import { useEffect } from "preact/hooks";
import { useLocation, useRoute } from "preact-iso";
import { api, isMissing, message, post } from "../api.ts";
import { LoadFailed } from "../components/placeholder.tsx";
import { plural } from "../format.ts";
import { addPasskey, passkeyName } from "../passkey.ts";
import { googleStart } from "../paths.ts";
import { me, meta } from "../session.ts";

/** One screen: a passkey is the default, because it's one tap on a phone (06·6). */
export function Join() {
  const { params } = useRoute();
  const { route } = useLocation();
  const preview = useSignal<InvitePreview | null>(null);
  const gone = useSignal(false);
  const failed = useSignal(false);
  const attempt = useSignal(0);
  const name = useSignal("");
  const password = useSignal("");
  const usePassword = useSignal(false);
  const error = useSignal<string | null>(null);
  const token = encodeURIComponent(params.token ?? "");

  useEffect(() => {
    failed.value = false;
    api<InvitePreview>(`/api/invites/${token}`)
      .then((body) => {
        preview.value = body;
      })
      .catch((failure) => {
        if (isMissing(failure)) gone.value = true;
        else failed.value = true;
      });
  }, [token, preview, gone, failed, attempt.value]);

  async function accept(withPasskey: boolean) {
    error.value = null;
    try {
      const { person } = await post<PersonResponse>(`/api/invites/${token}/accept`, {
        name: name.value,
        ...(withPasskey ? {} : { password: password.value }),
      });
      me.value = person;
      if (withPasskey) await addPasskey(passkeyName());
      route("/", true);
    } catch (failure) {
      error.value = message(failure, "That didn't work. You can add a passkey in Settings.");
      if (me.value) route("/settings/sign-in", true);
    }
  }

  if (gone.value) {
    return (
      <main class="screen">
        <h1 class="h1 m">This invite no longer works</h1>
        <p class="sub">Invites work once, for {plural(INVITE_DAYS, "day")}. Ask for a new one.</p>
      </main>
    );
  }
  const invite = preview.value;
  const org = (
    <div class="row">
      <span class="logo" />
      <b>{meta.value?.orgName}</b>
    </div>
  );
  if (!invite)
    return (
      <main class="screen">
        {org}
        {failed.value && (
          <LoadFailed
            retry={() => {
              attempt.value += 1;
            }}
          />
        )}
      </main>
    );
  return (
    <main class="screen">
      {org}
      <p class="sub">
        {invite.invitedBy} invited you{" "}
        {invite.artifact
          ? `to ${invite.artifact.title}`
          : invite.project
            ? `to ${invite.project.name}`
            : `as a ${invite.role}`}
        {invite.teams?.length ? `, in ${invite.teams.join(" and ")}` : ""}
      </p>
      <h1 class="h1">Join {invite.orgName}</h1>
      <label class="gh" for="join-name">
        Your name
      </label>
      <input
        id="join-name"
        class="field"
        autocomplete="name"
        value={name.value}
        onInput={(e) => {
          name.value = e.currentTarget.value;
        }}
      />
      <span class="gh">Email</span>
      <div class="field" style="color:var(--tx2)">
        {invite.email}
      </div>
      {usePassword.value && (
        <>
          <label class="gh" for="join-password">
            Password
          </label>
          <input
            id="join-password"
            class="field"
            type="password"
            autocomplete="new-password"
            minLength={PASSWORD_MIN}
            value={password.value}
            onInput={(e) => {
              password.value = e.currentTarget.value;
            }}
          />
        </>
      )}
      {error.value && <p class="err">{error.value}</p>}
      <div class="spacer" />
      {usePassword.value ? (
        <button
          type="button"
          class="btn ink"
          disabled={!name.value || password.value.length < PASSWORD_MIN}
          onClick={() => accept(false)}
        >
          Join
        </button>
      ) : (
        <>
          <button type="button" class="btn ink" disabled={!name.value} onClick={() => accept(true)}>
            <ScanFace />
            Create a passkey
          </button>
          {meta.value?.google && (
            <a class="btn soft" href={googleStart("invite", { invite: params.token ?? "" })}>
              Continue with Google
            </a>
          )}
          <button
            type="button"
            class="btn"
            onClick={() => {
              usePassword.value = true;
            }}
          >
            Use a password instead
          </button>
        </>
      )}
      <p class="fn center">You can add the other one later in Settings.</p>
    </main>
  );
}
