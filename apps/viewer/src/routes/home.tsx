import type { ActivityPage, ArtifactCard, Home as HomeData, ProjectRow } from "@artifacts/schema";
import { DAY_MS } from "@artifacts/schema/constants";
import { useSignal } from "@preact/signals";
import { ArrowLeft, ArrowRight, Plus, Search } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef } from "preact/hooks";
import { lazy, useLocation } from "preact-iso";
import { activityCopy } from "../activity-copy.ts";
import { AgentMark, ArtifactRow, Avatar, Byline, Cover } from "../components/cards.tsx";
import { SignedIn } from "../components/guard.tsx";
import { OrgLogo } from "../components/identity-image.tsx";
import { Loaded } from "../components/loaded.tsx";
import { CodeFailed, orFailed } from "../components/or-failed.tsx";
import { PlaceholderRows } from "../components/placeholder.tsx";
import { Sheet } from "../components/sheet.tsx";
import { Shell } from "../components/shell.tsx";
import { TYPES } from "../components/type-icon.tsx";
import { ago, plural } from "../format.ts";
import { artifactHref, projectHref } from "../paths.ts";
import { type Remote, usePoll } from "../poll.ts";
import { me, meta } from "../session.ts";
import { readStored, writeStored } from "../storage.ts";
import { useTitle } from "../title.ts";
import "./home.css";

const NewSheet = lazy(
  orFailed(
    () => import("../components/new-sheet.tsx").then((m) => m.NewSheet),
    ({ onClose }) => (
      <Sheet title="New item" onClose={onClose}>
        <CodeFailed />
      </Sheet>
    ),
  ),
);
const WAITING = 3;
const BRIEFS = 4;
const LOG = 6;
const PAGE_SIZE = 20;

const VISIT_GAP_MS = 30 * 60 * 1000;

function previousVisit(key: string, now: number) {
  const saved = Number(readStored(key));
  return saved > 0 && saved <= now ? saved : undefined;
}

const dateLabel = (date: Date) =>
  date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

function activityTime(iso: string | number, now: number) {
  const date = new Date(iso);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return time;
  return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

function changes(activity: ActivityPage | null, since: number) {
  const items = activity?.items ?? [];
  const bySpace = new Map<string, number>();
  let versions = 0;
  let agentVersions = 0;
  let comments = 0;
  for (const item of items) {
    if (item.you || Date.parse(item.createdAt) <= since) continue;
    if (item.kind === "published" || item.kind === "checkpointed") {
      versions += 1;
      if (item.agent) agentVersions += 1;
      const space = item.artifact?.project;
      if (space) bySpace.set(space, (bySpace.get(space) ?? 0) + 1);
    }
    if (item.kind === "commented" || item.kind === "replied") comments += 1;
  }
  const last = items.at(-1);
  const truncated = !!activity?.nextCursor && (!last || Date.parse(last.createdAt) > since);
  return { versions, agentVersions, comments, bySpace, truncated };
}

function MorningNote({
  now,
  seenAt,
  update,
  waiting,
}: {
  now: number;
  seenAt?: number;
  update: ReturnType<typeof changes> | null;
  waiting?: number;
}) {
  const hour = new Date(now).getHours();
  const greeting =
    hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const firstName = me.value?.name.trim().split(/\s+/, 1)[0];
  let news: ComponentChildren;
  if (update) {
    const { versions, agentVersions, comments, truncated } = update;
    if (versions || comments) {
      news = (
        <>
          {seenAt === undefined ? "In the past day" : "Since you last looked"}, there{" "}
          {versions + comments === 1 ? "was" : "were"} {truncated && "at least "}
          {versions > 0 && (
            <span class={agentVersions === versions ? "home-version-count" : undefined}>
              {plural(versions, "new version")}
            </span>
          )}
          {versions > 0 && comments > 0 && " and "}
          {comments > 0 && plural(comments, "comment")}
        </>
      );
    } else if (!truncated && waiting === 0) {
      news =
        seenAt === undefined ? "It’s been quiet in the past day" : "It’s been quiet since you last looked";
    }
  }
  return (
    <p class="home-note">
      {greeting}
      {firstName ? `, ${firstName}` : ""}
      {news || waiting ? ". " : "."}
      {news}
      {news && waiting ? ", and " : ""}
      {!!waiting && (
        <>
          <mark>{plural(waiting, "item")}</mark> {waiting === 1 ? "is" : "are"} waiting on you
        </>
      )}
      {news || waiting ? "." : ""}
    </p>
  );
}

function MoreLink({ href, children }: { href: string; children: ComponentChildren }) {
  return (
    <a class="home-more" href={href}>
      {children} <ArrowRight aria-hidden="true" />
    </a>
  );
}

function NeedsYou({
  cards,
  spaceName,
  href,
}: {
  cards: ArtifactCard[];
  spaceName: (slug: string) => string;
  href: string;
}) {
  return (
    <section class="home-needs" aria-labelledby="home-needs">
      <h2 id="home-needs">Needs you</h2>
      {cards.length ? (
        // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics when CSS removes the markers.
        <ol class="home-needs-list" role="list">
          {cards.slice(0, WAITING).map((card, index) => (
            <li key={card.id}>
              <a class="home-need" href={artifactHref(card)}>
                <Cover card={card} />
                <div>
                  <span class="home-number" aria-hidden="true">
                    {index + 1}
                  </span>
                  <strong>{card.title}</strong>
                  <p class="home-card-meta">
                    {card.counts.repliesToYou > 0 ? (
                      <span class={card.agent ? "home-agent" : "home-person"}>
                        {plural(card.counts.repliesToYou, "reply", "replies")} to you
                      </span>
                    ) : card.counts.open > 0 ? (
                      <span class="home-person">{plural(card.counts.open, "open comment")}</span>
                    ) : (
                      <span class="home-person">Review v{card.latestVersion}</span>
                    )}{" "}
                    in {spaceName(card.project)}
                  </p>
                </div>
              </a>
            </li>
          ))}
        </ol>
      ) : (
        <p class="home-empty">Nothing is waiting on you.</p>
      )}
      {cards.length > WAITING && <MoreLink href={href}>See all {cards.length} waiting</MoreLink>}
    </section>
  );
}

function StoryMeta({ card, spaceName }: { card: ArtifactCard; spaceName: (slug: string) => string }) {
  return (
    <>
      {spaceName(card.project)}
      {card.type && `, ${TYPES[card.type].label.toLowerCase()}`}
    </>
  );
}

function FrontPage({
  cards,
  recentCount,
  newCount,
  since,
  spaceName,
  recentHref,
}: {
  cards: ArtifactCard[];
  recentCount: number;
  newCount: string | null;
  since: string;
  spaceName: (slug: string) => string;
  recentHref: string;
}) {
  const lead =
    cards.find((card) => "renderHash" in card.cover) ??
    cards.find((card) => card.latestVersion > 0) ??
    cards[0];
  const briefs = cards.filter((card) => card.id !== lead?.id).slice(0, BRIEFS);
  const agentWork = lead?.agent && briefs.every((card) => card.agent);
  const summary = lead?.summary ?? (lead && "summary" in lead.cover ? lead.cover.summary : undefined);
  return (
    <section aria-labelledby="home-front-title">
      <div class="home-section-head">
        <h2 id="home-front-title">{agentWork ? "New from your agents" : "Front page"}</h2>
        {newCount && (
          <span>
            {newCount} {since}
          </span>
        )}
      </div>
      {lead ? (
        <div class="home-stories">
          <article class="home-lead">
            <a href={artifactHref(lead)} aria-labelledby="home-lead-title">
              <Cover card={lead} eager />
              <div class="home-kicker">
                <StoryMeta card={lead} spaceName={spaceName} />
              </div>
              <h3 id="home-lead-title">{lead.title}</h3>
            </a>
            {summary && <p class="home-standfirst">{summary}</p>}
            {lead.latestVersion > 0 ? (
              <div class="home-byline">
                {lead.agent && <AgentMark />}
                <Byline card={lead} />
                {!!lead.counts.changedFrames && (
                  <span class={lead.agent ? "home-agent" : undefined}>
                    {plural(lead.counts.changedFrames, "frame")} changed
                  </span>
                )}
                {!!lead.counts.repliesToYou && (
                  <span class={lead.agent ? "home-agent" : "home-person"}>
                    {plural(lead.counts.repliesToYou, "reply", "replies")} to you
                  </span>
                )}
              </div>
            ) : (
              <p class="home-card-meta">Being made</p>
            )}
          </article>
          {(briefs.length > 0 || recentCount > 1) && (
            <div class="home-briefs">
              {/* biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics when CSS removes the markers. */}
              <ol role="list" start={2}>
                {briefs.map((card, index) => (
                  <li key={card.id}>
                    <a class="home-brief" href={artifactHref(card)}>
                      <span class="home-number" aria-hidden="true">
                        {index + 2}
                      </span>
                      <div>
                        <strong>{card.title}</strong>
                        <p class="home-card-meta">
                          <StoryMeta card={card} spaceName={spaceName} />,{" "}
                          {card.latestVersion === 0 ? "being made" : ago(card.publishedAt)}
                        </p>
                      </div>
                      <Cover card={card} />
                    </a>
                  </li>
                ))}
              </ol>
              {recentCount > 1 + Math.min(briefs.length, BRIEFS - 1) && (
                <div class={recentCount <= 1 + briefs.length ? "home-phone-more" : undefined}>
                  <MoreLink href={recentHref}>See all {recentCount} recent items</MoreLink>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <p class="home-empty">No recent items yet.</p>
      )}
    </section>
  );
}

function OvernightLog({ poll, now, since }: { poll: Remote<ActivityPage>; now: number; since?: number }) {
  const lines = poll.data.value?.items.slice(0, LOG);
  const oldest = lines?.at(-1);
  const away = since !== undefined && !!oldest && Date.parse(oldest.createdAt) > since;
  return (
    <section aria-labelledby="home-log-title">
      <div class="home-section-head">
        <h2 id="home-log-title">{away ? "While you were away" : "Recent activity"}</h2>
        {away && <span>Since {activityTime(since, now)}</span>}
      </div>
      <Loaded from={[poll]} value={lines} placeholder={<PlaceholderRows rows={3} />}>
        {(items) =>
          items.length ? (
            // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics when CSS removes the markers.
            <ul class="home-log" role="list">
              {items.map((item) => {
                const { actor, action } = activityCopy(item);
                const copy = (
                  <>
                    <b class={item.agent ? "home-agent" : "home-person"}>{item.you ? "You" : actor}</b>{" "}
                    {action}
                  </>
                );
                return (
                  <li key={item.id}>
                    <time dateTime={item.createdAt}>{activityTime(item.createdAt, now)}</time>
                    <p>{item.artifact ? <a href={artifactHref(item.artifact)}>{copy}</a> : copy}</p>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p class="home-empty">No activity yet.</p>
          )
        }
      </Loaded>
      <MoreLink href="/activity">See all activity</MoreLink>
    </section>
  );
}

function Spaces({ spaces, bySpace }: { spaces: ProjectRow[]; bySpace: Map<string, number> }) {
  const shortcuts = spaces.filter(({ kind }) => kind !== "wiki");
  if (!shortcuts.length) return null;
  return (
    <nav aria-label="Spaces" class="home-spaces">
      <a href="/projects">Spaces</a>
      {shortcuts.map(({ id, slug, name }) => {
        const count = bySpace.get(slug) ?? 0;
        return (
          <a
            key={id}
            href={projectHref(slug)}
            aria-label={count > 0 ? `${name}, ${plural(count, "new version")}` : undefined}
          >
            {name} {count > 0 && <span>{count}</span>}
          </a>
        );
      })}
    </nav>
  );
}

function HomeList({
  title,
  cards,
  page,
  href,
  back,
}: {
  title: string;
  cards: ArtifactCard[];
  page: number;
  href: (page: number) => string;
  back: string;
}) {
  const last = Math.max(1, Math.ceil(cards.length / PAGE_SIZE));
  const current = Math.min(page, last);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // preact-iso preserves the scroll position when only the query changes.
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [current, title]);
  return (
    <>
      <a class="home-more home-back" href={back}>
        <ArrowLeft aria-hidden="true" /> Home
      </a>
      <h1 class="home-note" ref={heading} tabIndex={-1}>
        {title}
      </h1>
      {cards.length ? (
        <div class="group">
          {cards.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE).map((card) => (
            <ArtifactRow key={card.id} card={card} showStatus={card.status.kind !== "waiting"} />
          ))}
        </div>
      ) : (
        <p class="home-empty">No items to show.</p>
      )}
      {last > 1 && (
        <nav class="home-list-pages" aria-label="Page">
          {current > 1 && <a href={href(current - 1)}>Previous</a>}
          <span>
            Page {current} of {last}
          </span>
          {current < last && <a href={href(current + 1)}>Next</a>}
        </nav>
      )}
    </>
  );
}

function HomeScreen({ remote, spaces }: { remote: Remote<HomeData>; spaces: ProjectRow[] }) {
  const { query, route } = useLocation();
  const params: Record<string, string> = query.type ? { type: query.type } : {};
  const typeQuery = query.type ? `?${new URLSearchParams(params)}` : "";
  const view = query.view === "waiting" || query.view === "recent" ? query.view : null;
  const filtered = usePoll<HomeData>(query.type ? `/api/home${typeQuery}` : null, 60_000);
  const home = query.type ? filtered : remote;
  const activity = usePoll<ActivityPage>(view ? null : "/api/activity", 60_000);
  const creating = useSignal(false);
  const search = useSignal("");
  const key = `artifacts.home.last-visit.${me.value?.id}`;
  const wake = useSignal(0);
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === "visible") wake.value += 1;
    };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [wake]);
  // wake.value re-reads the clock when the tab returns.
  const [now, seenAt] = useMemo(() => {
    const now = Date.now();
    return [now, previousVisit(key, now)] as const;
  }, [key, wake.value]);
  const loaded =
    !!home.data.value &&
    !!activity.data.value &&
    !home.loading &&
    !activity.loading &&
    !home.error.value &&
    !activity.error.value;
  useEffect(() => {
    if (view || !loaded) return;
    // Coming back from an artifact a minute later shouldn't wipe what was new.
    const previous = previousVisit(key, Date.now());
    if (previous !== undefined && now - previous < VISIT_GAP_MS) return;
    writeStored(key, String(now));
  }, [key, loaded, now, view]);
  const href = (view: string, page = 1) =>
    `/?${new URLSearchParams({ ...params, view, ...(page > 1 ? { page: String(page) } : {}) })}`;
  const searchHref = (q: string) => `/search?${new URLSearchParams({ ...params, q })}`;
  const names = new Map(spaces.map(({ slug, name }) => [slug, name]));
  const spaceName = (slug: string) => names.get(slug) ?? slug;
  const update = changes(activity.data.value, seenAt ?? now - DAY_MS);
  useTitle(view === "waiting" ? "Needs you" : view === "recent" ? "Recent items" : "Home");

  return (
    <div class="home-page">
      <header class="home-header">
        <div class="home-brand">
          <OrgLogo /> {meta.value?.orgName}
        </div>
        <time class="home-date" dateTime={new Date(now).toISOString().slice(0, 10)}>
          {dateLabel(new Date(now))}
        </time>
        <div class="home-tools">
          <form
            class="search home-search"
            onSubmit={(event) => {
              event.preventDefault();
              route(searchHref(search.value.trim()));
            }}
          >
            <Search aria-hidden="true" />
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
          <a class="round home-search-link" href={searchHref("")} aria-label="Search">
            <Search />
          </a>
          <button
            type="button"
            class="btn ink home-new"
            aria-label="New item"
            onClick={() => {
              creating.value = true;
            }}
          >
            <Plus aria-hidden="true" /> <span>New</span>
          </button>
          <Avatar
            name={me.value?.name ?? ""}
            pictureUrl={me.value?.pictureUrl}
            href="/settings"
            label="Settings"
            you
          />
        </div>
      </header>
      {!view && (
        <>
          <h1 class="home-page-title">Home</h1>
          <MorningNote
            now={now}
            seenAt={seenAt}
            update={activity.data.value ? update : null}
            waiting={home.data.value?.waiting.length}
          />
        </>
      )}
      <Loaded from={[home]} value={home.data.value} placeholder={<PlaceholderRows rows={3} />}>
        {(data) => {
          const waiting = [...data.waiting].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
          const cards = data.frontPage ?? data.recent;
          const frontIds = new Set(cards.map(({ id }) => id));
          const recent = [...cards, ...data.recent.filter(({ id }) => !frontIds.has(id))];
          // Items already in Needs you don't repeat on the front page, unless nothing else is new.
          const needed = new Set(waiting.slice(0, WAITING).map(({ id }) => id));
          const fresh = cards.filter(({ id }) => !needed.has(id));
          const frontCards = fresh.length ? fresh : cards;
          if (view) {
            return (
              <HomeList
                title={view === "waiting" ? "Needs you" : "Recent items"}
                cards={view === "waiting" ? waiting : recent}
                page={Math.max(1, Number.parseInt(query.page ?? "", 10) || 1)}
                href={(page) => href(view, page)}
                back={`/${typeQuery}`}
              />
            );
          }
          return (
            <>
              <NeedsYou cards={waiting} spaceName={spaceName} href={href("waiting")} />
              <FrontPage
                cards={frontCards}
                recentCount={recent.length}
                newCount={
                  update.versions > 0 ? `${update.truncated ? "At least " : ""}${update.versions}` : null
                }
                since={seenAt === undefined ? "in the past day" : `since ${activityTime(seenAt, now)}`}
                spaceName={spaceName}
                recentHref={href("recent")}
              />
            </>
          );
        }}
      </Loaded>
      {!view && (
        <>
          <OvernightLog poll={activity} now={now} since={seenAt} />
          <Spaces spaces={spaces} bySpace={update.bySpace} />
        </>
      )}
      {creating.value && (
        <NewSheet
          initial={null}
          onClose={() => {
            creating.value = false;
          }}
          onStarted={() => {
            creating.value = false;
            void home.refresh();
          }}
        />
      )}
    </div>
  );
}

export const Home = () => (
  <SignedIn>
    <Shell wide>{(remote, spaces) => <HomeScreen remote={remote} spaces={spaces} />}</Shell>
  </SignedIn>
);
