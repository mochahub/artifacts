import type { ComponentType } from "preact";
import { lazy, useRoute } from "preact-iso";
import { SignedIn } from "../../components/guard.tsx";
import { CodeFailed, orFailed } from "../../components/or-failed.tsx";
import { useTitle } from "../../title.ts";
import { Frame, isAdmin, isMember, ORGANIZATION } from "./frame.tsx";

const PageFailed = () => (
  <Frame title="Settings">
    <CodeFailed />
  </Frame>
);
const page = <P,>(load: () => Promise<ComponentType<P>>) => lazy(orFailed(load, PageFailed));

const SignIn = page(() => import("./sign-in.tsx").then((m) => m.SignInSettings));
const Notifications = page(() => import("./notifications.tsx").then((m) => m.Notifications));
const Agents = page(() => import("./agents.tsx").then((m) => m.Agents));
const Tokens = page(() => import("./tokens.tsx").then((m) => m.Tokens));
const OrgTokens = page(() => import("./tokens.tsx").then((m) => m.OrgTokens));
const OrgSettings = page(() => import("./org.tsx").then((m) => m.OrgSettings));
const People = page(() => import("./people.tsx").then((m) => m.People));
const Teams = page(() => import("./teams.tsx").then((m) => m.Teams));
const TeamDetail = page(() => import("./teams.tsx").then((m) => m.TeamDetail));
const Domains = page(() => import("./domains.tsx").then((m) => m.Domains));
const Brand = page(() => import("./brand.tsx").then((m) => m.BrandSettings));
const Google = page(() => import("./google.tsx").then((m) => m.GoogleSetup));
const DeletedItems = page(() => import("./deleted.tsx").then((m) => m.DeletedItems));
const Librarian = page(() => import("../../librarian/settings.tsx").then((m) => m.LibrarianSettings));
const RunLogs = page(() => import("../../librarian/runs.tsx").then((m) => m.RunLogs));

const PAGES = {
  "sign-in": SignIn,
  notifications: Notifications,
  agents: Agents,
  tokens: Tokens,
  org: OrgSettings,
  people: People,
  teams: Teams,
  domains: Domains,
  brand: Brand,
  google: Google,
  "org-tokens": OrgTokens,
  librarian: Librarian,
  deleted: DeletedItems,
};

export function Settings() {
  const { path, params } = useRoute();
  const section = path.split("/")[2] ?? "";
  // Teams stay open to members: a team lead manages their own team, and the server checks each change.
  const organization =
    section === "deleted" || (section === "teams" && isMember())
      ? undefined
      : ORGANIZATION.find(([id]) => id === section);
  const Page = Object.hasOwn(PAGES, section) ? PAGES[section as keyof typeof PAGES] : SignIn;
  useTitle("Settings");
  return (
    <SignedIn>
      {organization && !isAdmin() ? (
        <Frame title={section === "org" ? "Organization" : organization[1]}>
          <p class="sub">Only admins can change this.</p>
        </Frame>
      ) : params.slug ? (
        <TeamDetail slug={params.slug} />
      ) : path.startsWith("/settings/librarian/runs") ? (
        <RunLogs />
      ) : (
        <Page />
      )}
    </SignedIn>
  );
}
