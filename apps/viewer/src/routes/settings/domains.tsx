import type { OrgInfo } from "@artifacts/schema";
import { Loaded } from "../../components/loaded.tsx";
import { PlaceholderRows } from "../../components/placeholder.tsx";
import { usePoll } from "../../poll.ts";
import { Frame } from "./frame.tsx";

export function Domains() {
  const org = usePoll<OrgInfo>("/api/org", 60_000);
  return (
    <Frame title="Domains">
      <Loaded from={[org]} value={org.data.value?.domains} placeholder={<PlaceholderRows rows={3} />}>
        {(domains) => <List domains={domains} />}
      </Loaded>
    </Frame>
  );
}

function List({ domains }: { domains: OrgInfo["domains"] }) {
  const primary = new URL(domains.publicUrl).host;
  return (
    <>
      <h2 class="gh">Primary domain</h2>
      <div class="group settings-domains">
        <div class="li">
          <div class="grow">
            <div class="tt">{primary}</div>
            <div class="ss">
              Set by the server's PUBLIC_URL setting. Sign-in links, Google sign-in and share links use it.
            </div>
          </div>
        </div>
      </div>
      {domains.moreUrls.length > 0 && (
        <>
          <h2 class="gh">Also answers at</h2>
          <p class="fn settings-domain-note">
            These addresses open the same viewer. Sign in separately on each domain.
          </p>
          <div class="group settings-domains">
            {domains.moreUrls.map((url) => (
              <div class="li" key={url}>
                <div class="grow">
                  <div class="tt">{new URL(url).host}</div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      <h2 class="gh">Passkeys</h2>
      <div class="group settings-domains">
        <div class="li">
          <div class="grow">
            <div class="tt">{domains.home}</div>
            <div class="ss">Home of your passkeys. Keep it attached.</div>
          </div>
        </div>
      </div>
      <h2 class="gh">Live previews</h2>
      <div class="group settings-domains">
        <div class="li">
          <div class="grow">
            <div class="tt">{domains.contentUrl ? new URL(domains.contentUrl).host : "Not set up"}</div>
            <div class="ss">Where interactive frames run, walled off from your account.</div>
          </div>
        </div>
      </div>
      <p class="fn">
        Passkeys made on the home domain also work on your other domains in Safari on iOS 18+, Chrome 128+ and
        Firefox 152+. Older browsers use the password.
      </p>
    </>
  );
}
