import type { ActivityItem, ActivityPage } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { activityCopy } from "../activity-copy.ts";
import { AgentMark, Avatar } from "../components/cards.tsx";
import { SignedIn } from "../components/guard.tsx";
import { Loaded } from "../components/loaded.tsx";
import { PlaceholderRows } from "../components/placeholder.tsx";
import { Shell } from "../components/shell.tsx";
import { ago } from "../format.ts";
import { artifactHref } from "../paths.ts";
import { usePoll } from "../poll.ts";
import { useTitle } from "../title.ts";

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });

function Feed() {
  const filter = useSignal("all");
  const poll = usePoll<ActivityPage>(`/api/activity?filter=${filter.value}`, 60_000);
  useTitle("Activity");

  return (
    <Shell>
      <h1 class="h1 l">Activity</h1>
      <div class="seg">
        {[
          ["all", "All"],
          ["agents", "Agents"],
          ["people", "People"],
        ].map(([value, label]) => (
          <button
            type="button"
            key={value}
            aria-pressed={filter.value === value}
            onClick={() => {
              filter.value = value as string;
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <Loaded from={[poll]} value={poll.data.value?.items} placeholder={<PlaceholderRows rows={4} />}>
        {(items) => (
          <>
            {!poll.loading && items.length === 0 && <div class="empty">Nothing yet.</div>}
            <Days items={items} />
          </>
        )}
      </Loaded>
    </Shell>
  );
}

function Days({ items }: { items: ActivityItem[] }) {
  const days = [...new Set(items.map((item) => day(item.createdAt)))];
  return (
    <>
      {days.map((label) => (
        <>
          <span class="gh" key={label}>
            {label}
          </span>
          <div class="group">
            {items
              .filter((item) => day(item.createdAt) === label)
              .map((item) => {
                const { actor, action } = activityCopy(item);
                return (
                  <a class="li" key={item.id} href={item.artifact ? artifactHref(item.artifact) : undefined}>
                    {item.agent ? <AgentMark /> : <Avatar pictureUrl={item.pictureUrl} name={item.actor} />}
                    <div class="grow">
                      <div class="tt" style="font-weight:400">
                        <b>{actor}</b> {action}
                      </div>
                      <div class="ss">{ago(item.createdAt)}</div>
                    </div>
                  </a>
                );
              })}
          </div>
        </>
      ))}
    </>
  );
}

export const Activity = () => (
  <SignedIn>
    <Feed />
  </SignedIn>
);
