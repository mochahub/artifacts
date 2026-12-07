import type { Profile } from "@artifacts/schema";
import { useLocation } from "preact-iso";
import { Avatar } from "../../components/cards.tsx";
import { useSignInOn401 } from "../../components/guard.tsx";
import { ImageSetting } from "../../components/image-setting.tsx";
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
