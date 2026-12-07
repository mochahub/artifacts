import { ChevronLeft, ChevronRight } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useRoute } from "preact-iso";
import { post } from "../../api.ts";
import { useAction } from "../../components/reauth.tsx";
import { ThemeSwitcher } from "../../components/theme-switcher.tsx";
import { forgetDrafts } from "../../editing/forget.ts";
import { clearOffline, turnOffNotifications } from "../../notify.ts";
import { invalidateIdentity, me } from "../../session.ts";
import "./settings.css";

export const isAdmin = () => me.value?.role === "owner" || me.value?.role === "admin";
/** Members (not guests) see their teams; team leads manage theirs, and the server checks each change. */
export const isMember = () => isAdmin() || me.value?.role === "member";

const ACCOUNT = [
  ["profile", "Profile"],
  ["notifications", "Notifications"],
  ["sign-in", "Sign-in"],
  ["tokens", "Tokens", "Your command-line access"],
  ["agents", "Agents", "Your machines and MCP connections"],
] as const;

export const ORGANIZATION = [
  ["org", "General", "Name, defaults and link sharing"],
  ["people", "People"],
  ["teams", "Teams"],
  ["domains", "Domains"],
  ["brand", "Brand"],
  ["google", "Google sign-in"],
  ["deleted", "Deleted items"],
  ["org-tokens", "Organization tokens"],
  ["librarian", "Librarian"],
] as const;

function SettingsGroup({
  title,
  rows,
  path,
}: {
  title: string;
  rows: readonly (readonly [string, string, string?])[];
  path: string;
}) {
  return (
    <section class="settings-group">
      <h2 class="gh">{title}</h2>
      <div class="group">
        {rows.map(([section, title, description]) => {
          const href = `/settings/${section}`;
          return (
            <a class="li" href={href} key={href} aria-current={path === href ? "page" : undefined}>
              <div class="grow">
                <div class="tt">{title}</div>
                {description && <div class="ss">{description}</div>}
              </div>
              <ChevronRight class="chev" />
            </a>
          );
        })}
      </div>
    </section>
  );
}

function SettingsNav({ path, index }: { path: string; index: boolean }) {
  const action = useAction();
  return (
    <nav class="settings-nav" aria-label="Settings">
      <div class="settings-heading">
        <a class="back" href="/">
          <ChevronLeft />
          Home
        </a>
        {index ? <h1 class="h1">Settings</h1> : <div class="h1">Settings</div>}
      </div>
      <SettingsGroup
        title="Your account"
        rows={
          isAdmin()
            ? ACCOUNT
            : [
                ...ACCOUNT,
                ["deleted", "Recently deleted"],
                ...(isMember() ? [["teams", "Teams", "Teams you're in or lead"] as const] : []),
              ]
        }
        path={path}
      />
      {isAdmin() && <SettingsGroup title="Organization" rows={ORGANIZATION} path={path} />}
      <section class="settings-group">
        <h2 class="gh">Appearance</h2>
        <ThemeSwitcher />
      </section>
      {action.error.value && <p class="err">{action.error.value}</p>}
      <button
        type="button"
        class="btn soft"
        onClick={() =>
          action.run(async () => {
            // Before the session ends: the next person on this device shouldn't get these.
            await turnOffNotifications().catch(() => {});
            await post("/api/auth/logout");
            await clearOffline();
            await forgetDrafts().catch(() => {});
            invalidateIdentity();
            location.href = "/sign-in";
          })
        }
      >
        Sign out
      </button>
      {action.sheet}
    </nav>
  );
}

/** Settings pages share a desktop sidebar. On phones the index is the navigation screen. */
export function Frame({
  title,
  back = "/settings",
  backLabel = "Settings",
  children,
}: {
  title: ComponentChildren;
  back?: string;
  backLabel?: string;
  children: ComponentChildren;
}) {
  const { path } = useRoute();
  const index = path === "/settings";
  // A guest has only their profile here: no sidebar of account pages they can't open.
  const insideSettings = (index || path.startsWith("/settings/")) && !!me.value;
  const section = path.split("/")[2];
  const page = (
    <main class="main settings-page">
      {!index && (
        <a class={insideSettings && back === "/settings" ? "back settings-back" : "back"} href={back}>
          <ChevronLeft />
          {backLabel}
        </a>
      )}
      {index ? <h2 class="h1">{title}</h2> : <h1 class="h1">{title}</h1>}
      {children}
    </main>
  );
  return insideSettings ? (
    <div class={index ? "settings-layout settings-index" : "settings-layout"}>
      <SettingsNav path={index ? "/settings/sign-in" : `/settings/${section}`} index={index} />
      {page}
    </div>
  ) : (
    page
  );
}
