import type {
  AccessAdded,
  Artifact,
  ArtifactAccess,
  PeopleSearch,
  ProjectAccessList,
  ProjectPermission,
  ShareLinkState,
  TeamList,
} from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { Check, ChevronDown, Copy, Link2, Lock, Users, X } from "lucide-preact";
import { useEffect } from "preact/hooks";
import { api, del, post } from "../api.ts";
import { copy } from "../clipboard.ts";
import { capitalize, plural } from "../format.ts";
import { artifactHref, projectHref, teamHref } from "../paths.ts";
import { usePoll } from "../poll.ts";
import { meta } from "../session.ts";
import { Avatar } from "./cards.tsx";
import { useAction } from "./reauth.tsx";
import { Select } from "./select.tsx";
import { Sheet } from "./sheet.tsx";

type Level = ProjectPermission;
export const LEVELS: Record<Level, string> = {
  view: "Can view",
  comment: "Can comment",
  edit: "Can edit",
  publish: "Can publish",
  manage: "Can manage",
};

type Inherited = ProjectAccessList["inherited"][number] | ArtifactAccess["inherited"][number];
type Picked =
  | ({ kind: "person" } & PeopleSearch["people"][number])
  | ({ kind: "team" } & TeamList["teams"][number]);
const looksLikeEmail = (text: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);

/** A level, always in the same words. It's a native menu, so it works the same with a thumb. */
function LevelSelect({
  value,
  levels,
  label,
  onChange,
}: {
  value: Level;
  levels: Level[];
  label: string;
  onChange(level: Level): void;
}) {
  return (
    <Select
      wrap="level"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.currentTarget.value as Level)}
    >
      {levels.map((level) => (
        <option value={level} key={level}>
          {LEVELS[level]}
        </option>
      ))}
    </Select>
  );
}

/**
 * One field for people, teams and addresses. Each keystroke past the second looks people up; teams
 * are few, so they're fetched once. A reviewer who published something gets a 403 on both and can
 * still type an address.
 */
export function Picker({
  onPick,
  onEmail,
  placeholder = "Add a person, team or email",
  skip = [],
  teams = true,
}: {
  onPick(choice: Picked): void;
  onEmail?(email: string): void;
  placeholder?: string;
  skip?: string[];
  teams?: boolean;
}) {
  const query = useSignal("");
  const people = useSignal<Picked[]>([]);
  const allTeams = useSignal<Picked[]>([]);
  useEffect(() => {
    if (!teams) return;
    api<TeamList>("/api/teams")
      .then((body) => {
        allTeams.value = body.teams.map((team) => ({ ...team, kind: "team" }));
      })
      .catch(() => {});
  }, [allTeams, teams]);
  const q = query.value.trim();
  useEffect(() => {
    if (q.length < 2) {
      people.value = [];
      return;
    }
    const timer = setTimeout(() => {
      api<PeopleSearch>(`/api/people/search?q=${encodeURIComponent(q)}`)
        .then((body) => {
          people.value = body.people.map((person) => ({ ...person, kind: "person" }));
        })
        .catch(() => {});
    }, 200);
    return () => clearTimeout(timer);
  }, [q, people]);
  const lower = q.toLowerCase();
  const matches =
    q.length < 2
      ? []
      : [...allTeams.value.filter((team) => team.name.toLowerCase().includes(lower)), ...people.value].filter(
          (choice) => !skip.includes(choice.id),
        );
  const finish = (action: () => void) => {
    action();
    query.value = "";
    people.value = [];
  };
  return (
    <>
      <input
        class="field grow"
        type="search"
        autocomplete="off"
        enterKeyHint="done"
        aria-label={placeholder}
        placeholder={placeholder}
        value={query.value}
        onInput={(e) => {
          query.value = e.currentTarget.value;
        }}
      />
      {(matches.length > 0 || (onEmail && looksLikeEmail(q))) && (
        <div class="group">
          {matches.map((choice) => (
            <button
              type="button"
              class="li btn-li"
              key={choice.id}
              onClick={() => finish(() => onPick(choice))}
            >
              {choice.kind === "team" ? (
                <Users />
              ) : (
                <Avatar pictureUrl={choice.pictureUrl} name={choice.name} />
              )}
              <div class="grow">
                <div class="tt">{choice.name}</div>
                <div class="ss">
                  {choice.kind === "team" ? plural(choice.members, "person", "people") : choice.email}
                </div>
              </div>
            </button>
          ))}
          {onEmail && looksLikeEmail(q) && !matches.some((c) => c.kind === "person" && c.email === q) && (
            <button type="button" class="li btn-li" onClick={() => finish(() => onEmail(q))}>
              <div class="grow">
                <div class="tt">Invite {q}</div>
                <div class="ss">As an outside person, with a link you send them</div>
              </div>
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** Why someone has access, in a word or two. A team links to itself, because that's where it changes. */
function Reason({ row }: { row: Inherited }) {
  if (row.via === "publisher") return <>, published this</>;
  if (row.via === "role") return <>, via role</>;
  return (
    <>
      {row.sources.map((source, i) => (
        <span key={source.slug}>
          {i === 0 ? ", via " : " and "}
          <a href={source.kind === "team" ? teamHref(source.slug) : projectHref(source.slug)}>
            {source.name}
          </a>
        </span>
      ))}
      {row.capped && ", capped by role"}
    </>
  );
}

function InheritedRows({ rows, space }: { rows: Inherited[]; space?: string }) {
  if (rows.length === 0) return null;
  return (
    <div class="group">
      {rows.map((row) => (
        <div class="li" key={row.id}>
          <Avatar pictureUrl={row.pictureUrl} name={row.name} />
          <div class="grow">
            <div class="tt">{row.name}</div>
            <div class="ss">
              {row.role !== "member" ? `${capitalize(row.role)}, ` : ""}
              {row.level !== "none" && LEVELS[row.level]}
              {space ? (
                "fromSpace" in row && row.fromSpace ? (
                  `, from the ${space} space`
                ) : (
                  ", from this item"
                )
              ) : (
                <Reason row={row} />
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** One artifact's people, general access and reusable link. */
export function ShareSheet({
  artifact,
  onClose,
  onChanged,
}: {
  artifact: Artifact;
  onClose(): void;
  onChanged(): void;
}) {
  const path = `/api/artifacts/${artifact.id}`;
  const access = usePoll<ArtifactAccess>(`${path}/access`, 60_000, { remember: false });
  const links = usePoll<ShareLinkState>(`${path}/link`, 60_000, { remember: false });
  const url = useSignal<string | null>(null);
  const adding = useSignal<Level>("comment");
  const choosing = useSignal(false);
  const resetting = useSignal(false);
  const busy = useSignal(false);
  const action = useAction({ after: access.refresh });
  const { run, error } = action;
  const data = access.data.value;
  const visibility = useSignal(artifact.visibility);
  const link = links.data.value?.link;
  const general = link ? "link" : visibility.value;
  const org = meta.value?.orgName;
  const orgLabel = data?.project?.restricted
    ? `People in the ${data.project.name} space`
    : org
      ? `Everyone at ${org}`
      : "Everyone in the organization";
  const options = [
    { value: "me", label: "Only people added", note: "People with access can open it.", Icon: Lock },
    { value: "org", label: orgLabel, note: "Sign-in required.", Icon: Users },
    {
      value: "link",
      label: "Anyone with the link",
      note: "Guests give a name when they comment.",
      Icon: Link2,
    },
  ] as const;
  const selected = options.find((option) => option.value === general) ?? options[0];
  const SelectedIcon = selected.Icon;
  type Expires = "1d" | "7d" | "30d" | null;
  const changeLink = (work: () => Promise<void>) => {
    if (busy.value) return;
    busy.value = true;
    void run(async () => {
      try {
        await work();
      } finally {
        url.value = null;
        await links.refresh();
        busy.value = false;
      }
    });
  };
  const saveLink = (permission: "view" | "comment", expiresIn?: Expires) =>
    api(`${path}/link`, { method: "PUT", json: { permission, expiresIn } });
  const changeGeneral = (value: typeof general) =>
    changeLink(async () => {
      if (value !== general) {
        if (value === "link") await saveLink("view");
        else {
          if (visibility.value !== value) {
            await api(path, { method: "PATCH", json: { visibility: value } });
            visibility.value = value;
            onChanged();
          }
          if (link) await del(`${path}/link`);
        }
      }
      choosing.value = false;
    });
  const setPerson = (email: string, level: Level) =>
    run(async () => {
      const made = await post<AccessAdded>(`/api/artifacts/${artifact.id}/access`, {
        email,
        permission: level,
      });
      if ("url" in made) {
        url.value = made.url;
        copy(made.url);
      }
    });
  const setTeam = (id: string, level: Level) =>
    run(async () => {
      await api(`/api/artifacts/${artifact.id}/teams/${id}`, { method: "PUT", json: { permission: level } });
    });
  // Can edit is for wiki pages: the editor works on them only (13, "Permissions").
  const levels: Level[] =
    artifact.projectKind === "wiki" ? ["view", "comment", "edit", "publish"] : ["view", "comment", "publish"];
  const restricted = data?.project?.restricted;
  // Until it's loaded, the links stay hidden rather than appear and vanish.
  const outside = data?.canShareOutside === true;

  return (
    <Sheet title={`Share ${artifact.title}`} onClose={onClose}>
      <div class="share-item">
        <div class="addrow">
          <Picker
            skip={[...(data?.people ?? []), ...(data?.teams ?? [])].map((row) => row.id)}
            onPick={(choice) =>
              choice.kind === "team"
                ? setTeam(choice.id, adding.value)
                : setPerson(choice.email, adding.value)
            }
            onEmail={outside ? (email) => setPerson(email, adding.value) : undefined}
            placeholder={outside ? "Add people, teams or an email" : "Add people or teams"}
          />
          <LevelSelect
            value={adding.value}
            levels={levels}
            label="Level for who you add"
            onChange={(level) => {
              adding.value = level;
            }}
          />
        </div>
        <h3 class="gh share-heading">People with access</h3>
        {((data?.teams.length ?? 0) > 0 || (data?.people.length ?? 0) > 0) && (
          <div class="group">
            {data?.teams.map((team) => (
              <div class="li" key={team.id}>
                <Users />
                <div class="grow">
                  <div class="tt">
                    <a href={teamHref(team.slug)}>{team.name}</a>
                  </div>
                  <div class="ss">
                    {plural(team.members, "person", "people")}, from this item
                    {team.viaToken && ", added by an agent"}
                  </div>
                  {team.viaToken && (
                    <button type="button" class="linkish" onClick={() => setTeam(team.id, team.permission)}>
                      Confirm so they can approve
                    </button>
                  )}
                </div>
                <LevelSelect
                  value={team.permission}
                  levels={levels}
                  label={`Level for ${team.name}`}
                  onChange={(level) => setTeam(team.id, level)}
                />
                <button
                  type="button"
                  class="icon-btn"
                  aria-label={`Remove ${team.name}`}
                  onClick={() => run(() => del(`/api/artifacts/${artifact.id}/teams/${team.id}`))}
                >
                  <X />
                </button>
              </div>
            ))}
            {data?.people.map((person) => (
              <div class="li" key={person.id}>
                <Avatar pictureUrl={person.pictureUrl} name={person.name} />
                <div class="grow">
                  <div class="tt">{person.name}</div>
                  <div class="ss">From this item</div>
                </div>
                <LevelSelect
                  value={person.permission}
                  levels={person.role === "outside" ? ["view", "comment"] : levels}
                  label={`Level for ${person.name}`}
                  onChange={(level) => setPerson(person.email, level)}
                />
                <button
                  type="button"
                  class="icon-btn"
                  aria-label={`Remove ${person.name}`}
                  onClick={() => run(() => del(`/api/artifacts/${artifact.id}/access/${person.id}`))}
                >
                  <X />
                </button>
              </div>
            ))}
          </div>
        )}
        {data?.spaceTeams && data.spaceTeams.length > 0 && (
          <div class="group">
            {data.spaceTeams.map((team) => (
              <div class="li" key={team.id}>
                <Users />
                <div class="grow">
                  <div class="tt">
                    <a href={teamHref(team.slug)}>{team.name}</a>
                  </div>
                  <div class="ss">From the {data.project?.name ?? artifact.project} space</div>
                </div>
                <span class="ss">{LEVELS[team.permission]}</span>
              </div>
            ))}
          </div>
        )}
        <InheritedRows rows={data?.inherited ?? []} space={data?.project?.name ?? artifact.project} />
        <h3 class="gh share-heading">General access</h3>
        <div class="group">
          {choosing.value ? (
            options.map(({ value, label, note, Icon }) => (
              <button
                type="button"
                class="li btn-li"
                key={value}
                disabled={busy.value || (value === "link" && (!outside || data?.linkSharing === false))}
                aria-pressed={general === value}
                onClick={() => changeGeneral(value)}
              >
                <Icon />
                <span class="grow">
                  <span class="tt">{label}</span>
                  <span class="ss">{note}</span>
                </span>
                {general === value && <Check />}
              </button>
            ))
          ) : (
            <button
              type="button"
              class="li btn-li"
              aria-label="Change general access"
              aria-expanded={choosing.value}
              disabled={!data || !links.data.value || busy.value}
              onClick={() => {
                choosing.value = true;
              }}
            >
              <SelectedIcon />
              <span class="grow">
                <span class="tt">{selected.label}</span>
                <span class="ss">{selected.note}</span>
              </span>
              <ChevronDown />
            </button>
          )}
          {link && !choosing.value && (
            <div class="share-link-settings">
              <fieldset class="share-link-level" aria-label="Link permission">
                {(["view", "comment"] as const).map((permission) => (
                  <button
                    type="button"
                    key={permission}
                    disabled={busy.value}
                    aria-pressed={link.permission === permission}
                    onClick={() => {
                      if (link.permission !== permission)
                        changeLink(async () => {
                          await saveLink(permission);
                        });
                    }}
                  >
                    {LEVELS[permission]}
                  </button>
                ))}
              </fieldset>
              <Select
                class="field"
                aria-label="Link expiry"
                disabled={busy.value}
                value={link.expiresAt ? "current" : ""}
                onChange={(e) => {
                  const expires = (e.currentTarget.value || null) as Expires;
                  changeLink(async () => {
                    await saveLink(link.permission, expires);
                  });
                }}
              >
                {link.expiresAt && (
                  <option value="current" disabled>
                    Expires {new Date(link.expiresAt).toLocaleDateString()}
                  </option>
                )}
                <option value="">Never expires</option>
                <option value="1d">Expires in 1 day</option>
                <option value="7d">Expires in 7 days</option>
                <option value="30d">Expires in 30 days</option>
              </Select>
            </div>
          )}
        </div>
        {restricted && !outside && (
          <p class="fn">Only managers of this space can make links or invite outside people.</p>
        )}
        {data?.linkSharing === false && <p class="fn">Link sharing is turned off for this organization.</p>}
        {(error.value || links.error.value || access.error.value) && (
          <p class="err">{error.value ?? links.error.value?.message ?? access.error.value?.message}</p>
        )}
        {link?.url === null && (
          <p class="fn">
            This link still works for anyone who has it, but it can't be shown again. Reset it to get a new
            link.
          </p>
        )}
        {resetting.value ? (
          <>
            <p class="fn">Reset this link? The old link will stop working.</p>
            <div class="share-link-actions">
              <button
                type="button"
                class="btn soft"
                disabled={busy.value}
                onClick={() => {
                  resetting.value = false;
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                class="btn ink"
                disabled={busy.value}
                onClick={() =>
                  changeLink(async () => {
                    await post(`${path}/link/reset`);
                    resetting.value = false;
                  })
                }
              >
                Reset link
              </button>
            </div>
          </>
        ) : (
          <div class="share-link-actions">
            <button
              type="button"
              class="btn ink"
              disabled={!links.data.value || link?.url === null || busy.value}
              onClick={() => {
                const href = link?.url ?? new URL(artifactHref(artifact), location.origin).href;
                url.value = href;
                copy(href);
              }}
            >
              <Copy />
              Copy link
            </button>
            {link && (
              <button
                type="button"
                class="btn soft"
                disabled={busy.value}
                onClick={() => {
                  resetting.value = true;
                }}
              >
                Reset
              </button>
            )}
          </div>
        )}
        {url.value && (
          <p class="mono share-url" data-testid="share-url">
            {url.value}
          </p>
        )}
        {(links.data.value?.legacy.length ?? 0) > 0 && (
          <>
            <h3 class="gh share-heading">Older links</h3>
            <div class="group">
              {links.data.value?.legacy.map((old) => (
                <div class="li" key={old.id}>
                  <div class="grow">
                    <div class="tt">{old.permission === "view" ? "View link" : "Comment link"}</div>
                    <div class="ss">
                      {old.expiresAt ? `Until ${new Date(old.expiresAt).toLocaleDateString()}` : "No expiry"}
                    </div>
                  </div>
                  <button
                    type="button"
                    class="btn soft fit"
                    disabled={busy.value}
                    onClick={() =>
                      changeLink(async () => {
                        await del(`${path}/links/${old.id}`);
                      })
                    }
                  >
                    Revoke
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      {action.sheet}
    </Sheet>
  );
}

const list = (names: string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** What restricting does, said before it happens. Links and invites stay live unless you say otherwise. */
function RestrictConfirm({
  access,
  onConfirm,
  onCancel,
}: {
  access: ProjectAccessList;
  onConfirm(revokeLinks: boolean): void;
  onCancel(): void;
}) {
  const revoke = useSignal(false);
  const { impact, project } = access;
  const live = impact.links + impact.invites;
  const named = impact.loses > impact.names.length ? [...impact.names, "others"] : impact.names;
  return (
    <>
      <p class="sub">
        {impact.loses > 0
          ? `${plural(impact.loses, "person loses", "people lose")} access, including ${list(named)}.`
          : "Nobody here loses access."}{" "}
        Anyone who published here, or was added to one artifact, keeps just that. Admins still see it.
      </p>
      {impact.tokens > 0 && (
        <p class="sub">
          {plural(impact.tokens, "organization token", "organization tokens")} over all spaces will stop
          reaching it. Name this space on a token to keep it working.
        </p>
      )}
      {live > 0 && (
        <button
          type="button"
          class="li btn-li card"
          aria-pressed={revoke.value}
          onClick={() => {
            revoke.value = !revoke.value;
          }}
        >
          <div class="grow">
            <div class="tt">Revoke links and invites too</div>
            <div class="ss">
              {[
                impact.links ? `${plural(impact.links, "share link")}` : null,
                impact.invites ? `${plural(impact.invites, "outside invite")}` : null,
              ]
                .filter(Boolean)
                .join(" and ")}{" "}
              stay live otherwise
            </div>
          </div>
          {revoke.value && <Check />}
        </button>
      )}
      <button type="button" class="btn ink" onClick={() => onConfirm(revoke.value)}>
        Restrict {project.name}
      </button>
      <button type="button" class="btn soft" onClick={onCancel}>
        Keep it open
      </button>
    </>
  );
}

/** A whole project's access: the same sheet as an artifact's, a level higher (05·1). */
export function ProjectShareSheet({
  slug,
  wiki,
  onClose,
  onChanged,
}: {
  slug: string;
  /** A wiki's sharing offers Can edit, which gives edit on its pages. */
  wiki?: boolean;
  onClose(): void;
  onChanged(): void;
}) {
  const path = `/api/projects/${encodeURIComponent(slug)}/access`;
  const access = usePoll<ProjectAccessList>(path, 60_000);
  const adding = useSignal<Level>("comment");
  const url = useSignal<string | null>(null);
  const confirming = useSignal(false);
  const action = useAction({ after: access.refresh });
  const { run, error } = action;
  const data = access.data.value;
  const levels: Level[] = wiki
    ? ["view", "comment", "edit", "publish", "manage"]
    : ["view", "comment", "publish", "manage"];
  const set = (subject: string, level: Level) =>
    run(() => api(`${path}/${subject}`, { method: "PUT", json: { permission: level } }));
  const invite = (email: string) =>
    run(async () => {
      const made = await post<AccessAdded>(path, { email, permission: adding.value });
      if ("url" in made) {
        url.value = made.url;
        copy(made.url);
      }
    });
  const setRestricted = (restricted: boolean, revokeLinks = false) =>
    run(async () => {
      await api(path, { method: "PATCH", json: { restricted, revokeLinks } });
      confirming.value = false;
      onChanged();
    });

  if (!data) {
    return (
      <Sheet title="Share" onClose={onClose}>
        {access.error.value && <p class="err">{access.error.value.message}</p>}
      </Sheet>
    );
  }
  if (confirming.value) {
    return (
      <Sheet title={`Restrict ${data.project.name}?`} onClose={onClose}>
        <RestrictConfirm
          access={data}
          onConfirm={(revoke) => setRestricted(true, revoke)}
          onCancel={() => {
            confirming.value = false;
          }}
        />
        {error.value && <p class="err">{error.value}</p>}
        {action.sheet}
      </Sheet>
    );
  }
  const change = data.canChange;
  return (
    <Sheet title={`Share ${data.project.name}`} onClose={onClose}>
      <span class="gh">Who has access</span>
      <div class="seg">
        <button
          type="button"
          aria-pressed={!data.project.restricted}
          disabled={!change}
          onClick={() => data.project.restricted && setRestricted(false)}
        >
          Org
        </button>
        <button
          type="button"
          aria-pressed={data.project.restricted}
          disabled={!change}
          onClick={() => {
            if (!data.project.restricted) confirming.value = true;
          }}
        >
          Only people added
        </button>
      </div>
      {change && (
        <div class="addrow">
          <Picker
            skip={[...data.people, ...data.teams].map((row) => row.id)}
            onPick={(choice) => set(`${choice.kind}:${choice.id}`, adding.value)}
            onEmail={invite}
          />
          <LevelSelect
            value={adding.value}
            levels={levels}
            label="Level for who you add"
            onChange={(level) => {
              adding.value = level;
            }}
          />
        </div>
      )}
      {url.value && (
        <div class="card" style="padding:10px 14px">
          <div class="mono" style="font-size:14px;overflow-wrap:anywhere" data-testid="share-url">
            {url.value}
          </div>
        </div>
      )}
      {data.teams.length + data.people.length > 0 && (
        <div class="group">
          {data.teams.map((team) => (
            <div class="li" key={team.id}>
              <Users />
              <div class="grow">
                <div class="tt">
                  <a href={teamHref(team.slug)}>{team.name}</a>
                </div>
                <div class="ss">{plural(team.members, "person", "people")}</div>
              </div>
              {change ? (
                <LevelSelect
                  value={team.permission}
                  levels={levels}
                  label={`Level for ${team.name}`}
                  onChange={(level) => set(`team:${team.id}`, level)}
                />
              ) : (
                <span class="ss">{LEVELS[team.permission]}</span>
              )}
              {change && (
                <button
                  type="button"
                  class="icon-btn"
                  aria-label={`Remove ${team.name}`}
                  onClick={() => run(() => del(`${path}/team:${team.id}`))}
                >
                  <X />
                </button>
              )}
            </div>
          ))}
          {data.people.map((person) => (
            <div class="li" key={person.id}>
              <Avatar pictureUrl={person.pictureUrl} name={person.name} />
              <div class="grow">
                <div class="tt">{person.name}</div>
                {(person.role !== "member" || person.capped) && (
                  <div class="ss">
                    {capitalize(person.role)}
                    {person.capped && ", capped by role"}
                  </div>
                )}
              </div>
              {change ? (
                <LevelSelect
                  value={person.permission}
                  levels={person.role === "outside" ? ["view", "comment"] : levels}
                  label={`Level for ${person.name}`}
                  onChange={(level) => set(`person:${person.id}`, level)}
                />
              ) : (
                <span class="ss">{LEVELS[person.permission]}</span>
              )}
              {change && (
                <button
                  type="button"
                  class="icon-btn"
                  aria-label={`Remove ${person.name}`}
                  onClick={() => run(() => del(`${path}/person:${person.id}`))}
                >
                  <X />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <InheritedRows rows={data.inherited} />
      {error.value && <p class="err">{error.value}</p>}
      <p class="fn">
        Reviewers and outside people stop at commenting.
        {wiki ? " Can edit changes this wiki's pages in the browser." : ""} Can publish adds new artifacts,
        and only managers change someone else's.
      </p>
      {action.sheet}
    </Sheet>
  );
}
