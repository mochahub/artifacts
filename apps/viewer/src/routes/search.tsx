import type { SearchFilters } from "@artifacts/schema";
import { SEARCH_FILTER_KEYS } from "@artifacts/schema/search";
import { useLocation } from "preact-iso";
import { SignedIn } from "../components/guard.tsx";
import { SearchBox } from "../components/search-box.tsx";
import { Shell } from "../components/shell.tsx";
import { useTitle } from "../title.ts";

export function SearchPage() {
  const { query } = useLocation();
  useTitle("Search");
  const filters: SearchFilters = {};
  for (const key of SEARCH_FILTER_KEYS) if (query[key]) filters[key] = query[key];
  return (
    <SignedIn>
      <Shell>
        <h1 class="h1 l">Search</h1>
        <SearchBox key={JSON.stringify(query)} initial={query.q} initialFilters={filters} />
      </Shell>
    </SignedIn>
  );
}
