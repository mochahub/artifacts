import type { ArtifactType, Home as HomeData } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { Plus, Search } from "lucide-preact";
import { lazy, useLocation } from "preact-iso";
import { ArtifactRow, Avatar, ReviewCard } from "../components/cards.tsx";
import { SignedIn } from "../components/guard.tsx";
import { Loaded } from "../components/loaded.tsx";
import { PlaceholderCard, PlaceholderRows } from "../components/placeholder.tsx";
import { Shell } from "../components/shell.tsx";
import { TypeTiles } from "../components/type-icon.tsx";
import { usePoll } from "../poll.ts";
import { me } from "../session.ts";
import { useTitle } from "../title.ts";

const NewSheet = lazy(() => import("../components/new-sheet.tsx").then((m) => m.NewSheet));

function HomeScreen() {
  const { query, route } = useLocation();
  const poll = usePoll<HomeData>(
    query.type ? `/api/home?type=${encodeURIComponent(query.type)}` : "/api/home",
    60_000,
  );
  const creating = useSignal<ArtifactType | null | undefined>(undefined);
  const search = useSignal("");
  const close = () => {
    creating.value = undefined;
  };
  useTitle("Home");
  return (
    <Shell wide>
      <div class="top">
        <h1 class="h1 l">Home</h1>
        <Avatar
          name={me.value?.name ?? ""}
          pictureUrl={me.value?.pictureUrl}
          href="/settings"
          label="Settings"
          you
        />
      </div>
      <div class="home-tools row">
        <form
          class="search grow"
          onSubmit={(event) => {
            event.preventDefault();
            route(
              `/search?${new URLSearchParams({ q: search.value.trim(), ...(query.type ? { type: query.type } : {}) })}`,
            );
          }}
        >
          <Search />
          <input
            type="search"
            aria-label="Search"
            placeholder="Search"
            value={search.value}
            onInput={(event) => {
              search.value = event.currentTarget.value;
            }}
          />
        </form>
        <button
          type="button"
          class="round home-new"
          aria-label="New item"
          onClick={() => {
            creating.value = null;
          }}
        >
          <Plus />
        </button>
      </div>
      <div class="home-types">
        <TypeTiles
          choose={(type) => {
            creating.value = type;
          }}
        />
      </div>
      <Loaded
        from={[poll]}
        value={poll.data.value}
        placeholder={
          <>
            <PlaceholderCard />
            <PlaceholderRows rows={2} />
          </>
        }
      >
        {(home) => (
          <>
            <h2 class="gh">Waiting on you</h2>
            {home.waiting.length ? (
              <>
                <div class="home-review grid">
                  {home.waiting.map((card) => (
                    <ReviewCard card={card} key={card.id} />
                  ))}
                </div>
                <div class="home-review-rows group">
                  {home.waiting.map((card) => (
                    <ArtifactRow card={card} key={card.id} showStatus={false} />
                  ))}
                </div>
              </>
            ) : (
              <div class="empty">Nothing is waiting on you.</div>
            )}
            <h2 class="gh">Recent</h2>
            {home.recent.length ? (
              <div class="group">
                {home.recent.map((card) => (
                  <ArtifactRow card={card} key={card.id} showStatus={card.status.kind !== "waiting"} />
                ))}
              </div>
            ) : (
              <div class="empty">No recent items.</div>
            )}
          </>
        )}
      </Loaded>
      {creating.value !== undefined && (
        <NewSheet
          initial={creating.value}
          onClose={close}
          onStarted={() => {
            close();
            void poll.refresh();
          }}
        />
      )}
    </Shell>
  );
}

export const Home = () => (
  <SignedIn>
    <HomeScreen />
  </SignedIn>
);
