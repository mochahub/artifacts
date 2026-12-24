import type { SearchFilterKey, SearchFilters, SearchOptions, SearchResults } from "@artifacts/schema";
import { parseSearchQuery, SEARCH_FILTER_KEYS, withoutSearchFilter } from "@artifacts/schema/search";
import { batch, useSignal } from "@preact/signals";
import { Check, Search as SearchIcon, X } from "lucide-preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { artifactHref, frameHref, threadHref } from "../paths.ts";
import { usePoll } from "../poll.ts";
import { Loaded } from "./loaded.tsx";
import { PlaceholderRows } from "./placeholder.tsx";
import { Sheet } from "./sheet.tsx";
import { TYPES } from "./type-icon.tsx";
import "./search-box.css";

const labels: Record<SearchFilterKey, string> = {
  type: "Type",
  tag: "Tag",
  space: "Space",
  owner: "Owner",
  status: "Status",
};
const types = [
  ...Object.entries(TYPES).map(([value, { label }]) => ({ value, label })),
  { value: "untyped", label: "Plain page" },
];

type ContentHit = SearchResults["content"][number];

/** A frame opens at that frame; anything else opens its page, or the artifact. */
const contentLink = (hit: ContentHit) =>
  hit.source === "frame" && hit.ref ? frameHref(hit, hit.pageKey, hit.ref) : artifactHref(hit, hit.pageKey);

/** The results list, shared by the Search tab and ⌘K. */
export function SearchBox({
  onPick,
  initial = "",
  initialFilters = {},
}: {
  onPick?(): void;
  initial?: string;
  initialFilters?: SearchFilters;
}) {
  const q = useSignal(initial);
  const settled = useSignal(initial);
  const picked = useSignal(initialFilters);
  const open = useSignal<SearchFilterKey | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const firstOption = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const filter = open.value;
  // A pause, not every key: each search reads everything this person can see.
  useEffect(() => {
    const timer = setTimeout(() => {
      settled.value = q.value;
    }, 200);
    return () => clearTimeout(timer);
  }, [q.value]);
  useEffect(() => field.current?.focus(), []);
  useLayoutEffect(() => {
    if (filter) firstOption.current?.focus({ preventScroll: true });
    else opener.current?.focus({ preventScroll: true });
  }, [filter]);

  const current = { ...picked.value, ...parseSearchQuery(q.value).filters };
  const parsed = parseSearchQuery(settled.value);
  const active = parsed.text.length >= 2 || Object.keys({ ...picked.value, ...parsed.filters }).length > 0;
  const poll = usePoll<SearchResults>(
    active ? `/api/search?${new URLSearchParams({ q: settled.value.trim(), ...picked.value })}` : null,
    3_600_000,
  );
  const remote = usePoll<SearchOptions>(
    (filter && filter !== "type") || current.tag || current.space || current.owner || current.status
      ? "/api/search/options"
      : null,
    60_000,
  );
  const choices = (key: SearchFilterKey) => (key === "type" ? types : (remote.data.value?.[key] ?? []));
  function selectedOption(key: SearchFilterKey) {
    const value = current[key]?.toLowerCase();
    if (value === undefined) return "";
    const options = choices(key);
    return (
      options.find((choice) => choice.value === value)?.value ??
      options.find((choice) => key === "space" && choice.value === `slug:${value}`)?.value ??
      options.find(
        (choice) =>
          ((key === "owner" || key === "space") && choice.label.toLowerCase() === value) ||
          (key === "status" && choice.value === `property:${value}`),
      )?.value ??
      value
    );
  }
  const closeFilter = () => {
    open.value = null;
  };
  function choose(key: SearchFilterKey, value: string) {
    const next = { ...picked.value };
    if (value) next[key] = value;
    else delete next[key];
    batch(() => {
      picked.value = next;
      const text = withoutSearchFilter(q.value, key);
      q.value = text;
      settled.value = text;
      closeFilter();
    });
  }

  const row = (href: string, title: string, sub: string, key: string) => (
    <a class="li" href={href} key={key} onClick={onPick}>
      <div class="grow">
        <div class="tt">{title}</div>
        <div class="ss">{sub}</div>
      </div>
    </a>
  );
  const search = (
    <div hidden={!!onPick && !!filter}>
      <label class="search">
        <SearchIcon />
        <input
          ref={field}
          placeholder="Search artifacts, their text and comments"
          aria-label="Search"
          value={q.value}
          onInput={(event) => {
            q.value = event.currentTarget.value;
          }}
        />
      </label>
      <fieldset class="search-filters" aria-label="Filters">
        {SEARCH_FILTER_KEYS.map((key) => {
          const value = current[key];
          const label = labels[key];
          const selected =
            value &&
            (choices(key).find((choice) => choice.value === selectedOption(key))?.label ??
              value.replace(/^(?:property|slug):/i, ""));
          return (
            <div class="search-filter" key={key}>
              <button
                type="button"
                aria-expanded={filter === key}
                aria-haspopup="dialog"
                onClick={(event) => {
                  opener.current = event.currentTarget;
                  open.value = key;
                }}
              >
                {label}
                {selected && (
                  <>
                    {" "}
                    <strong>{selected}</strong>
                  </>
                )}
              </button>
              {value && (
                <button
                  class="search-filter-clear"
                  type="button"
                  aria-label={`Clear ${label.toLowerCase()} filter`}
                  onClick={(event) => {
                    const trigger = event.currentTarget.previousElementSibling;
                    if (trigger instanceof HTMLButtonElement) trigger.focus();
                    choose(key, "");
                  }}
                >
                  <X aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </fieldset>
      {active && (
        // A first search shows its shape; a retyped one keeps the last results until the next arrive.
        <Loaded from={[poll]} value={poll.data.value} placeholder={<PlaceholderRows rows={3} />}>
          {(results) => <Hits results={results} loading={poll.loading} row={row} />}
        </Loaded>
      )}
    </div>
  );

  const selectedValue = filter ? selectedOption(filter) : "";
  const filterChoices = filter ? choices(filter) : [];
  const spaceNames = new Map<string, number>();
  if (filter === "space") {
    for (const { label } of filterChoices) spaceNames.set(label, (spaceNames.get(label) ?? 0) + 1);
  }
  const optionList = filter && (
    <div class="search-options">
      {filter !== "type" && remote.loading && <p class="ss">Loading options…</p>}
      {filter !== "type" && remote.error.value && (
        <button class="btn soft" type="button" onClick={() => void remote.refresh()}>
          Retry options
        </button>
      )}
      <div class="group">
        {[{ value: "", label: `Any ${labels[filter].toLowerCase()}` }, ...filterChoices].map(
          ({ value, label }, index) => {
            const selected = selectedValue === value;
            return (
              <button
                ref={index === 0 ? firstOption : undefined}
                type="button"
                class="li btn-li"
                key={value}
                aria-pressed={selected}
                onClick={() => choose(filter, value)}
              >
                <span class="grow">
                  <span class="tt">{label}</span>
                  {(spaceNames.get(label) ?? 0) > 1 && <span class="ss">{value.slice(5)}</span>}
                </span>
                {selected && <Check aria-hidden="true" />}
              </button>
            );
          },
        )}
      </div>
    </div>
  );
  if (onPick) {
    return (
      <Sheet title={filter ? labels[filter] : "Search"} onClose={filter ? closeFilter : onPick}>
        {search}
        {optionList}
      </Sheet>
    );
  }
  return (
    <>
      {search}
      {filter && (
        <Sheet title={labels[filter]} onClose={closeFilter}>
          {optionList}
        </Sheet>
      )}
    </>
  );
}

function Hits({
  results,
  loading,
  row,
}: {
  results: SearchResults;
  loading: boolean;
  row(href: string, title: string, sub: string, key: string): preact.JSX.Element;
}) {
  const content = results.content;
  const none =
    !loading &&
    results.artifacts.length + results.pages.length + results.comments.length + content.length === 0;
  return (
    <div class="search-results">
      {none && <div class="empty">Nothing found.</div>}
      {results.artifacts.length > 0 && (
        <>
          <h2 class="gh">Artifacts</h2>
          <div class="group">
            {results.artifacts.map((hit) =>
              row(artifactHref(hit), hit.title, hit.projectName ?? hit.project, hit.id),
            )}
          </div>
        </>
      )}
      {results.pages.length > 0 && (
        <>
          <h2 class="gh">Pages</h2>
          <div class="group">
            {results.pages.map((hit) =>
              row(
                artifactHref(hit, hit.pageKey),
                hit.pageTitle ?? hit.pageKey,
                hit.title,
                `${hit.id}/${hit.pageKey}`,
              ),
            )}
          </div>
        </>
      )}
      {content.length > 0 && (
        <>
          <h2 class="gh">In the text</h2>
          <div class="group">
            {content.map((hit) =>
              row(
                contentLink(hit),
                hit.snippet,
                hit.title,
                `${hit.id}/${hit.pageKey}/${hit.ref}/${hit.source}`,
              ),
            )}
          </div>
        </>
      )}
      {results.comments.length > 0 && (
        <>
          <h2 class="gh">Comments</h2>
          <div class="group">
            {results.comments.map((hit) =>
              row(
                threadHref(hit, hit.pageKey, hit.thread),
                hit.body,
                `${hit.author} on ${hit.title}`,
                `${hit.id}/${hit.thread}/${hit.body}`,
              ),
            )}
          </div>
        </>
      )}
    </div>
  );
}
