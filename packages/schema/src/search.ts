export const SEARCH_FILTER_KEYS = ["type", "tag", "space", "owner", "status"] as const;
export type SearchFilterKey = (typeof SEARCH_FILTER_KEYS)[number];
export type SearchFilters = Partial<Record<SearchFilterKey, string>>;
export type SearchOption = { value: string; label: string };
export type SearchOptions = Record<Exclude<SearchFilterKey, "type">, SearchOption[]>;

// Consume quoted free text too, so typing "type:docs" searches for those words.
const token =
  /(^|\s)(?:(type|tag|space|owner|status):("(?:\\.|[^"\\])*"|[^\s"]+)(?=\s|$)|\S*?"(?:\\.|[^"\\])*(?:"|$)|\S+)/gi;

/** Last value wins. A quoted value can contain whitespace, escaped quotes and backslashes. */
export function parseSearchQuery(input: string) {
  const filters: SearchFilters = {};
  const text = input.replace(token, (match, _boundary, key?: string, raw?: string) => {
    if (!key || !raw) return match;
    const value = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(["\\])/g, "$1") : raw;
    if (!value.trim()) return match;
    filters[key.toLowerCase() as SearchFilterKey] = value.trim();
    return "";
  });
  return { text: text.trim(), filters };
}

/** Change a filter in the UI without changing the words or the other filters a person typed. */
export function withoutSearchFilter(input: string, filter: SearchFilterKey) {
  return input
    .replace(token, (match, _boundary, key?: string) => (key?.toLowerCase() === filter ? "" : match))
    .trim();
}
