import type { CommentDelivery, Profile } from "@artifacts/schema";
import { COMMENT_SEND_MINUTES } from "@artifacts/schema/constants";
import { useSignal } from "@preact/signals";
import { ChevronRight } from "lucide-preact";
import { useLocation } from "preact-iso";
import { api, message } from "../../api.ts";
import { Avatar } from "../../components/cards.tsx";
import { useSignInOn401 } from "../../components/guard.tsx";
import { ImageSetting } from "../../components/image-setting.tsx";
import { Sheet } from "../../components/sheet.tsx";
import { ThemeSwitcher } from "../../components/theme-switcher.tsx";
import { safeNext } from "../../paths.ts";
import { usePoll } from "../../poll.ts";
import { me } from "../../session.ts";
import { useTitle } from "../../title.ts";
import { Frame } from "./frame.tsx";

export function ProfileSettings() {
  const { query } = useLocation();
  const remote = usePoll<Profile>("/api/profile", 60_000);
  useSignInOn401(remote.error.value?.status);
  useTitle("Profile");
  const profile = remote.data.value;
  const guest = profile?.email === null;
  return (
    <Frame
      title="Profile"
      back={guest ? safeNext(query.next) : "/settings"}
      backLabel={guest ? "Back" : "Settings"}
    >
      {profile && (
        <>
          <ImageSetting
            title="Profile picture"
            endpoint="/api/profile/picture"
            url={profile.pictureUrl}
            preview={<Avatar name={profile.name} pictureUrl={profile.pictureUrl} you />}
            onChange={(pictureUrl) => {
              remote.data.value = { ...profile, pictureUrl };
              if (me.value) me.value = { ...me.value, pictureUrl };
            }}
          />
          <label class="gh" for="profile-name">
            Name
          </label>
          <input class="field" id="profile-name" value={profile.name} readOnly />
          {profile.email !== null && (
            <>
              <label class="gh" for="profile-email">
                Email
              </label>
              <input class="field" id="profile-email" type="email" value={profile.email} readOnly />
            </>
          )}
          {profile.commentDelivery && (
            <CommentDeliverySetting
              value={profile.commentDelivery}
              onChange={(commentDelivery) => {
                remote.data.value = { ...profile, commentDelivery };
              }}
            />
          )}
          {guest && (
            <>
              <span class="gh">Appearance</span>
              <ThemeSwitcher />
            </>
          )}
        </>
      )}
      {remote.error.value && (
        <p class="err" role="alert">
          {remote.error.value.message}
        </p>
      )}
    </Frame>
  );
}

const minutesLabel = (minutes: number) =>
  minutes === 60 ? "1 hour" : `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
const OPTIONS: [key: string, label: string, choice: CommentDelivery | null][] = [
  ...COMMENT_SEND_MINUTES.map((minutes): [string, string, CommentDelivery] => [
    `${minutes}`,
    `${minutesLabel(minutes)} after my last comment`,
    { hold: false, minutes },
  ]),
  ["hold", "Only when I press Send now", null],
];
const keyOf = (value: CommentDelivery) => (value.hold ? "hold" : `${value.minutes}`);

/** When this person's comments go to the artifact's T3 agent (16). */
function CommentDeliverySetting({
  value,
  onChange,
}: {
  value: CommentDelivery;
  onChange(value: CommentDelivery): void;
}) {
  const open = useSignal(false);
  const error = useSignal<string | null>(null);
  const current = OPTIONS.find(([key]) => key === keyOf(value));
  async function save(next: CommentDelivery) {
    open.value = false;
    error.value = null;
    try {
      onChange(await api<CommentDelivery>("/api/profile/comment-delivery", { method: "PUT", json: next }));
    } catch (failure) {
      error.value = message(failure);
    }
  }
  return (
    <>
      <div class="group">
        <button
          type="button"
          class="li btn-li settings-choice"
          aria-haspopup="dialog"
          onClick={() => {
            open.value = true;
          }}
        >
          <span class="tt">Send comments to the agent</span>
          <span class="settings-value">{current?.[1]}</span>
          <ChevronRight class="chev" />
          <span class="ss">
            Your comments wait this long after your last one, and while you're still writing one.
          </span>
        </button>
      </div>
      {open.value && (
        <Sheet
          title="Send comments to the agent"
          onClose={() => {
            open.value = false;
          }}
        >
          <div class="group settings-options" role="radiogroup" aria-label="Send comments to the agent">
            {OPTIONS.map(([key, label, choice]) => (
              <label class="li" key={key}>
                <input
                  type="radio"
                  name="comment-delivery"
                  checked={key === keyOf(value)}
                  onChange={() => save(choice ?? { hold: true, minutes: value.minutes })}
                />
                <span class="tt">{label}</span>
              </label>
            ))}
          </div>
        </Sheet>
      )}
      {error.value && (
        <p class="err" role="alert">
          {error.value}
        </p>
      )}
    </>
  );
}
