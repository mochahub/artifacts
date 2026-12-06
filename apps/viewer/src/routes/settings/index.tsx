import { lazy, useRoute } from "preact-iso";
import { SignedIn } from "../../components/guard.tsx";
import { useTitle } from "../../title.ts";
import { Frame, isAdmin, isMember, ORGANIZATION } from "./frame.tsx";

const SignIn = lazy(() => import("./sign-in.tsx").then((m) => m.SignInSettings));
const Notifications = lazy(() => import("./notifications.tsx").then((m) => m.Notifications));
const Agents = lazy(() => import("./agents.tsx").then((m) => m.Agents));
const Tokens = lazy(() => import("./tokens.tsx").then((m) => m.Tokens));
const OrgTokens = lazy(() => import("./tokens.tsx").then((m) => m.OrgTokens));
const OrgSettings = lazy(() => import("./org.tsx").then((m) => m.OrgSettings));
const People = lazy(() => import("./people.tsx").then((m) => m.People));
const Teams = lazy(() => import("./teams.tsx").then((m) => m.Teams));
const TeamDetail = lazy(() => import("./teams.tsx").then((m) => m.TeamDetail));
const Domains = lazy(() => import("./domains.tsx").then((m) => m.Domains));
const Brand = lazy(() => import("./brand.tsx").then((m) => m.BrandSettings));
const Google = lazy(() => import("./google.tsx").then((m) => m.GoogleSetup));
const DeletedItems = lazy(() => import("./deleted.tsx").then((m) => m.DeletedItems));
const Librarian = lazy(() => import("../../librarian/settings.tsx").then((m) => m.LibrarianSettings));
const RunLogs = lazy(() => import("../../librarian/runs.tsx").then((m) => m.RunLogs));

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
