import type { SearchFilters, SearchOption, SearchOptions } from "@artifacts/schema";
import { sql } from "drizzle-orm";
import { type Caller, viewerId } from "../auth/caller.ts";
import type { Deps } from "../deps.ts";
import { typeFilter } from "./types.ts";

const reviewStatuses = {
  waiting: "Waiting on you",
  with_agent: "With the agent",
  approved: "Approved",
  not_reviewed: "Not reviewed yet",
  being_made: "Being made",
};

const ownerId = sql`coalesce(a.properties->>'ownerId', a.publisher_id::text)`;
const ownerJoin = sql`inner join people owner on owner.id::text = ${ownerId}
  and owner.org_id = a.org_id and owner.removed_at is null`;
const headJoin = sql`left join versions v
  on v.artifact_id = a.id and v.n = a.latest_version and v.deleted_at is null`;

export const searchIds = (ids: string[]) => sql`string_to_array(${ids.join(",")}, ',')::uuid[]`;

/** The caller's review status, with the same decision and unread-reply precedence as Home cards. */
function reviewStatus(caller: Caller) {
  const who = viewerId(caller);
  const view = who.person
    ? sql`left join views seen on seen.artifact_id = a.id and seen.person_id = ${who.person}`
    : who.guest
      ? sql`left join guest_views seen on seen.artifact_id = a.id and seen.guest_id = ${who.guest}`
      : sql``;
  const author = (table: "t" | "c") =>
    who.person ? sql`${sql.raw(table)}.author_person_id` : sql`${sql.raw(table)}.author_guest_id`;
  const identity = who.person ?? who.guest;
  const unread = identity
    ? sql`v.n > coalesce(seen.last_seen_version, 0) or exists (
      select 1 from threads t join comments c on c.thread_id = t.id
      where t.artifact_id = a.id and ${author("t")} = ${identity}
        and c.created_at > coalesce(seen.last_seen_at, 'epoch'::timestamptz)
        and (c.agent is not null or ${author("c")} is distinct from ${identity}::uuid)
    )`
    : sql`v.n > 0`;
  return {
    joins: sql`${view}
      left join lateral (
        select kind, version, created_at from decisions
        where artifact_id = a.id order by created_at desc limit 1
      ) decision on true`,
    value: sql`case
      when a.latest_version = 0 then 'being_made'
      when decision.kind = 'approved' and decision.version = v.n then 'approved'
      when decision.kind = 'changes_requested' and decision.created_at > v.published_at then 'with_agent'
      when ${unread} then 'waiting'
      else 'not_reviewed'
    end`,
  };
}

/** Narrow the permission-checked IDs before any of the result queries can page them. */
export async function filteredSearchIds(deps: Deps, caller: Caller, ids: string[], filters: SearchFilters) {
  let type: ReturnType<typeof typeFilter>;
  try {
    type = typeFilter(filters.type?.toLowerCase());
  } catch {
    // A half-typed or unknown `type:` matches nothing rather than failing the whole search.
    return [];
  }
  if (!ids.length || !Object.keys(filters).length) return ids;
  const { tag, owner } = filters;
  const space = filters.space?.toLowerCase();
  const pickedSlug = space?.startsWith("slug:") ? space.slice(5) : undefined;
  const status = filters.status?.toLowerCase();
  const review = status === "your_turn" ? "waiting" : status;
  const derived = review && Object.hasOwn(reviewStatuses, review) ? reviewStatus(caller) : null;
  const me = owner?.toLowerCase() === "me";
  const rows = await deps.db.execute<{ id: string }>(sql`
    select a.id
    from artifacts a
    ${tag || derived ? headJoin : sql``}
    ${space ? sql`join projects p on p.id = a.project_id` : sql``}
    ${owner && !me ? ownerJoin : sql``}
    ${derived?.joins ?? sql``}
    where a.id = any(${searchIds(ids)}) and a.archived_at is null and a.deleted_at is null
      ${type === null ? sql`and a.type is null` : type ? sql`and a.type = ${type}` : sql``}
      ${tag ? sql`and exists (select 1 from unnest(v.tags) tag where lower(tag) = lower(${tag}))` : sql``}
      ${
        pickedSlug !== undefined
          ? sql`and p.slug = ${pickedSlug}`
          : space
            ? sql`and (p.slug = ${space} or lower(p.name) = ${space})`
            : sql``
      }
      ${
        me
          ? sql`and ${ownerId} = ${viewerId(caller).person ?? null}`
          : owner
            ? sql`and (owner.id::text = lower(${owner}) or lower(owner.name) = lower(${owner}))`
            : sql``
      }
      ${
        derived
          ? sql`and ${derived.value} = ${review}`
          : status
            ? sql`and lower(a.properties->>'status') = ${status.replace(/^property:/, "")}`
            : sql``
      }
  `);
  return rows.map(({ id }) => id);
}

export async function searchOptions(deps: Deps, caller: Caller, ids: string[]): Promise<SearchOptions> {
  const person = viewerId(caller).person;
  const options: SearchOptions = {
    tag: [],
    space: [],
    owner: person ? [{ value: "me", label: "Me" }] : [],
    status: Object.entries(reviewStatuses).map(([value, label]) => ({ value, label })),
  };
  if (!ids.length) return options;

  const rows = await deps.db.execute<SearchOption & { field: keyof SearchOptions }>(sql`
    with allowed as (
      select a.* from artifacts a
      where a.id = any(${searchIds(ids)}) and a.archived_at is null and a.deleted_at is null
    )
    select 'tag' as field, lower(tag) as value, min(tag) as label from allowed a
      ${headJoin}, unnest(v.tags) tag group by lower(tag)
    union all
    select 'space', 'slug:' || p.slug, p.name from projects p
      join (select distinct project_id from allowed) used on used.project_id = p.id
    union all
    select distinct 'owner', owner.id::text, owner.name from allowed a ${ownerJoin}
      where owner.id::text is distinct from ${person ?? null}
    union all
    select 'status', 'property:' || lower(a.properties->>'status'), min(a.properties->>'status')
      from allowed a where a.properties->>'status' is not null group by lower(a.properties->>'status')
    order by label, value
  `);
  for (const { field, value, label } of rows) options[field].push({ value, label });
  return options;
}
