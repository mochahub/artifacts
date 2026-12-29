import { useSignal } from "@preact/signals";
import { type ComponentType, render } from "preact";
import { useEffect } from "preact/hooks";
import { ErrorBoundary, LocationProvider, lazy, Route, Router, useLocation, useRoute } from "preact-iso";
import { HoldLocation } from "./components/hold-location.tsx";
import { InstallSheet } from "./components/install.tsx";
import { NotFound } from "./components/loaded.tsx";
import { CodeFailed, orFailed, RouteFailed } from "./components/or-failed.tsx";
import { LoadFailed } from "./components/placeholder.tsx";
import { Sheet } from "./components/sheet.tsx";
import { askInstall, followTapped } from "./notify.ts";
import "./own-press.ts";
import { projectHref } from "./paths.ts";
import { Activity } from "./routes/activity.tsx";
import { AlmostReady } from "./routes/almost-ready.tsx";
import { ArtifactRoute } from "./routes/artifact.tsx";
import { ComparePage } from "./routes/compare.tsx";
import { Connect } from "./routes/connect.tsx";
import { Device } from "./routes/device.tsx";
import { GuestLanding } from "./routes/guest.tsx";
import { Home } from "./routes/home.tsx";
import { Join } from "./routes/join.tsx";
import { Reset } from "./routes/reset.tsx";
import { SignIn } from "./routes/sign-in.tsx";
import { boot, bootFailed, me, meta, ready } from "./session.ts";
import { initTheme } from "./theme.ts";
import "./styles/index.css";

const route = <P,>(load: () => Promise<ComponentType<P>>) => lazy(orFailed(load, RouteFailed));
const ProfileSettings = route(() => import("./routes/settings/profile.tsx").then((m) => m.ProfileSettings));
const SearchPage = route(() => import("./routes/search.tsx").then((m) => m.SearchPage));
const ProjectPage = route(() => import("./routes/project.tsx").then((m) => m.ProjectPage));
const Projects = route(() => import("./routes/projects.tsx").then((m) => m.Projects));
const ShareSource = route(() => import("./jobs/add-source.tsx").then((m) => m.ShareSource));
const Settings = route(() => import("./routes/settings/index.tsx").then((m) => m.Settings));
const SearchBox = lazy(
  orFailed<{ onPick(): void }>(
    () => import("./components/search-box.tsx").then((m) => m.SearchBox),
    ({ onPick }) => (
      <Sheet title="Search" onClose={onPick}>
        <CodeFailed />
      </Sheet>
    ),
  ),
);

/** A wiki's inbox is gone: sources are added on the wiki itself (17), and old links lead there. */
function ToWiki() {
  const { route } = useLocation();
  const { params } = useRoute();
  useEffect(() => route(projectHref(encodeURIComponent(params.wiki ?? "")), true), []);
  return null;
}

/** ⌘K, anywhere for anyone signed in (board 04). */
function QuickSearch() {
  const open = useSignal(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Something nearer took it first: in the editor, ⌘K is Link.
      if (event.defaultPrevented) return;
      if (event.key === "k" && (event.metaKey || event.ctrlKey) && me.value) {
        event.preventDefault();
        open.value = !open.value;
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  if (!open.value) return null;
  const close = () => {
    open.value = false;
  };
  return <SearchBox onPick={close} />;
}

// iOS can show the app before the worker hears of the tap, and a window still waking can miss its message.
const TAP_CHECKS_MS = [400, 1500, 3000];

/** A tap can land while starting, on coming back, or with the app already open. */
function TappedNotifications() {
  const { route } = useLocation();
  useEffect(() => {
    const follow = () =>
      followTapped((url) => {
        if (url !== location.pathname + location.search) route(url);
      });
    let checks: ReturnType<typeof setTimeout>[] = [];
    const watch = () => {
      checks.forEach(clearTimeout);
      follow();
      checks = TAP_CHECKS_MS.map((ms) => setTimeout(follow, ms));
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") watch();
    };
    watch();
    document.addEventListener("visibilitychange", onVisible);
    navigator.serviceWorker?.addEventListener("message", follow);
    navigator.serviceWorker?.startMessages();
    return () => {
      checks.forEach(clearTimeout);
      document.removeEventListener("visibilitychange", onVisible);
      navigator.serviceWorker?.removeEventListener("message", follow);
    };
  }, []);
  return null;
}

/** The router leaves the API's addresses to the browser: a link to a stored file is a download, not a page. */
const APP_LINKS = /^(?!(?:https?:\/\/[^/]+)?\/api\/)/;

function App() {
  if (!ready.value) return null;
  if (bootFailed.value) {
    return (
      <main class="screen">
        <h1 class="h1 m">The server isn't answering</h1>
        <LoadFailed retry={() => location.reload()} />
      </main>
    );
  }
  // In setup mode, every route renders the same page (06).
  if (!meta.value?.orgName) return <AlmostReady />;
  return (
    <LocationProvider scope={APP_LINKS}>
      <ErrorBoundary>
        <HoldLocation>
          <Router>
            <Route path="/" component={Home} />
            <Route path="/projects" component={Projects} />
            <Route path="/activity" component={Activity} />
            <Route path="/search" component={SearchPage} />
            <Route path="/sign-in" component={SignIn} />
            <Route path="/device" component={Device} />
            <Route path="/device/connect" component={Connect} />
            <Route path="/reset/:token" component={Reset} />
            <Route path="/join/:token" component={Join} />
            <Route path="/s/:token" component={GuestLanding} />
            <Route path="/settings" component={Settings} />
            <Route path="/settings/profile" component={ProfileSettings} />
            <Route path="/settings/:section" component={Settings} />
            <Route path="/settings/teams/:slug" component={Settings} />
            <Route path="/inbox/share" component={ShareSource} />
            <Route path="/wikis/:wiki/inbox" component={ToWiki} />
            <Route path="/:project" component={ProjectPage} />
            <Route path="/:project/:artifact" component={ArtifactRoute} />
            <Route path="/:project/:artifact/compare" component={ComparePage} />
            <Route path="/:project/:artifact/v/:n" component={ArtifactRoute} />
            <Route path="/:project/:artifact/v/:n/:page" component={ArtifactRoute} />
            <Route path="/:project/:artifact/:page" component={ArtifactRoute} />
            <Route default component={NotFound} />
          </Router>
        </HoldLocation>
        <QuickSearch />
        <TappedNotifications />
        {askInstall.value && (
          <InstallSheet
            onClose={() => {
              askInstall.value = false;
            }}
          />
        )}
      </ErrorBoundary>
    </LocationProvider>
  );
}

initTheme();
boot();
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
render(<App />, document.getElementById("app") as HTMLElement);
