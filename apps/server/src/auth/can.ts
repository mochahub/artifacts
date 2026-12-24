import type { TokenScope } from "@artifacts/schema";
import type { Caller, CallerPerson } from "./caller.ts";
import { guestCommentLink } from "./caller.ts";

const SESSION = ["person"] as const;
const PEOPLE = ["person", "cliToken"] as const;
const MEMBERS = ["person", "cliToken", "orgToken"] as const;
const COMMENTERS = ["person", "cliToken", "orgToken", "guest", "content"] as const;
const READERS = ["person", "cliToken", "orgToken", "guest", "content"] as const;

/**
 * Every action, and the only kinds of caller that can ever be allowed it (04). can() refuses everyone
 * else before anything else, and a route's handler sees its caller narrowed to these.
 */
const CALLER_KINDS = {
  "librarian.manage": SESSION,
  "librarian.logs": SESSION,
  "account.read": PEOPLE,
  "account.manage": SESSION,
  "profile.manage": ["person", "guest"],
  "home.read": MEMBERS,
  "project.list": MEMBERS,
  "project.read": MEMBERS,
  "project.create": MEMBERS,
  "artifact.read": READERS,
  "artifact.comment": COMMENTERS,
  "thread.resolve": SESSION,
  "artifact.decide": SESSION,
  "artifact.publish": MEMBERS,
  "artifact.cover": MEMBERS,
  "artifact.manage": PEOPLE,
  "artifact.share": PEOPLE,
  "artifact.archive": PEOPLE,
  "artifact.delete": PEOPLE,
  "artifact.purge": SESSION,
  "deleted.read": PEOPLE,
  "data.read": READERS,
  "data.write": COMMENTERS,
  "data.export": PEOPLE,
  "org.read": PEOPLE,
  "org.manage": SESSION,
  "people.read": PEOPLE,
  "people.manage": SESSION,
  "people.invite": PEOPLE,
  "tokens.manage": SESSION,
  "brand.read": MEMBERS,
  "brand.propose": PEOPLE,
  "brand.apply": SESSION,
  "people.search": SESSION,
  "team.read": PEOPLE,
  "team.manage": SESSION,
  "team.members": SESSION,
  "project.publish": MEMBERS,
  "project.update": SESSION,
  "project.access.read": PEOPLE,
  "project.access.write": SESSION,
  "artifact.share_outside": PEOPLE,
  "artifact.edit": MEMBERS,
  "artifact.accept": SESSION,
  "artifact.maintain": SESSION,
} as const satisfies Record<string, readonly Caller["kind"][]>;

export type Action = keyof typeof CALLER_KINDS;
export const ACTIONS = Object.keys(CALLER_KINDS) as Action[];
/** The callers an action can ever allow. */
export type CallerFor<A extends Action> = Extract<Caller, { kind: (typeof CALLER_KINDS)[A][number] }>;

/** What a person can do, from least to most. `manage` only ever comes from a project. `edit` is 13's. */
export type Level = "view" | "comment" | "edit" | "publish" | "manage";
type Standing = Level | "none";
const ORDER: Standing[] = ["none", "view", "comment", "edit", "publish", "manage"];
const atLeast = (level: Standing, wanted: Standing) => ORDER.indexOf(level) >= ORDER.indexOf(wanted);
const higher = (a: Standing, b: Standing) => (atLeast(a, b) ? a : b);
const best = (a: Level, b: Level) => higher(a, b) as Level;
/** The role cap: reviewers and outside people never go above commenting, so never edit either. */
const low = (level: Standing): Standing => (atLeast(level, "edit") ? "comment" : level);

/** One way a person holds access to an artifact. A token-made grant keeps `viaToken` (04). */
export type GrantSource =
  | {
      kind: "team";
      teamId: string;
      slug: string;
      name: string;
      level: Exclude<Level, "manage">;
      viaToken: boolean;
    }
  /** On the whole project: the person's own row, or through the team named. Tokens never make these. */
  | {
      kind: "project";
      team: { id: string; slug: string; name: string } | null;
      level: Level;
      viaToken: false;
    };
export type Grant = GrantSource & { personId: string };

/**
 * What a grant means on one artifact. Project "Can publish" only adds new artifacts: a new version can
 * carry a backend that reads everyone's `me` data, so on an artifact it's worth a comment. In a wiki,
 * project "Can publish" and "Can edit" both let a person edit its pages' text, which never touches a
 * backend (13, "The edit level"); outside a wiki a project `edit` grant is a comment too.
 */
const onArtifact = (source: GrantSource, inWiki: boolean): Level =>
  source.kind === "project" && (source.level === "publish" || source.level === "edit")
    ? inWiki
      ? "edit"
      : "comment"
    : source.level;

/** Project `manage` is for a person in a browser, so a token gets comment from it, and no more. */
const forToken = (source: GrantSource, inWiki: boolean): Level =>
  onArtifact(source, inWiki) === "manage" ? "comment" : onArtifact(source, inWiki);

/** One row per person. `confirmed` is the best level a person granted, so a token-made tie can't block them. */
export type Inherited = {
  personId: string;
  level: Level;
  confirmed: Level | null;
  sources: GrantSource[];
};

/**
 * What the grants on an artifact add up to. Both loaders call this, so every rule stays in this file.
 * Project grants reach `org` artifacts only: `me` stays private to its publisher and whoever is added.
 */
export function inherit(grants: Grant[], visibility: "me" | "org", inWiki = false): Inherited[] {
  const rows = new Map<string, Inherited>();
  for (const { personId, ...source } of grants) {
    if (source.kind === "project" && visibility === "me") continue;
    const level = onArtifact(source, inWiki);
    const row = rows.get(personId) ?? { personId, level, confirmed: null, sources: [] };
    row.level = higher(row.level, level) as Level;
    if (!source.viaToken) row.confirmed = higher(row.confirmed ?? "none", level) as Level;
    row.sources.push(source);
    rows.set(personId, row);
  }
  return [...rows.values()];
}

/** The best level each person holds on a project, for its resource. */
export function projectLevels(grants: Grant[]): { personId: string; level: Level }[] {
  const levels = new Map<string, Level>();
  for (const grant of grants) {
    levels.set(grant.personId, best(levels.get(grant.personId) ?? "view", grant.level));
  }
  return [...levels].map(([personId, level]) => ({ personId, level }));
}

/** What the role cap leaves of a grant. */
export const capFor = (person: { role: CallerPerson["role"] }, level: Level): Level =>
  person.role === "reviewer" || person.role === "outside" ? (low(level) as Level) : level;

export type ArtifactResource = {
  type: "artifact";
  id: string;
  projectId: string;
  visibility: "me" | "org";
  publisherId: string;
  archivedAt: Date | null;
  deletedAt: Date | null;
  deletedBy: string | null;
  /** artifact_access rows for this artifact. `viaToken`: a token granted it and no person has confirmed it. */
  access: { personId: string; permission: "view" | "comment" | "edit" | "publish"; viaToken: boolean }[];
  /** Open to the organization, or only to its grant holders. */
  restricted: boolean;
  /** The token that created this project, if any. See "Organization tokens" in 04. */
  projectTokenId: string | null;
  /** Its project is a wiki: the only place `artifact.edit` can hold (13). */
  inWiki: boolean;
  /** One row per person with access through a team or the project. */
  inherited: Inherited[];
};
export type TeamResource = { type: "team"; id: string; leadIds: string[] };
export type ProjectResource = {
  kind?: "project" | "wiki";
  type: "project";
  id: string;
  restricted: boolean;
  tokenId: string | null;
  /** The best level on this project for each person, directly or through a team, before the role cap. */
  grants: { personId: string; level: Level }[];
};
export type Resource = ArtifactResource | TeamResource | ProjectResource | { type: "org" };

const isAdmin = (person: { role: CallerPerson["role"] }) =>
  person.role === "owner" || person.role === "admin";
export const isMemberOrUp = (person: CallerPerson) => isAdmin(person) || person.role === "member";

/** The person a session or CLI token acts as. */
const personOf = (caller: Caller): CallerPerson | null =>
  caller.kind === "person" || caller.kind === "cliToken" ? caller.person : null;

/** An organization token: the projects it names, every open one if it names none, and any it created. */
const reaches = (
  token: Extract<Caller, { kind: "orgToken" }>,
  project: { id: string; restricted: boolean; tokenId: string | null },
) =>
  project.tokenId === token.tokenId ||
  (token.projectIds === null ? !project.restricted : token.projectIds.includes(project.id));

/** Sessions have no scopes; tokens have only theirs. */
const hasScope = (caller: Caller, scope: TokenScope) =>
  caller.kind === "person" ||
  ((caller.kind === "cliToken" || caller.kind === "orgToken") && caller.scopes.includes(scope));

const activeLink = (caller: Caller, artifactId: string) =>
  caller.kind === "guest"
    ? caller.links.find((link) => link.artifactId === artifactId && link.active)
    : undefined;

/**
 * What a person can do with an artifact, the rules in 04 in order. Everything below reads this, so they
 * can't drift apart. The role cap applies to every grant, so a reviewer or an outside person stops at
 * commenting. It doesn't touch the publisher: someone who published and was then made a reviewer keeps
 * managing their own work, as they always have. `session` is false for a token, which is narrower.
 */
export function effective(person: CallerPerson, artifact: ArtifactResource, session = true): Standing {
  if (isAdmin(person)) return "manage";
  const capped = (level: Standing) => (person.role === "member" ? level : low(level));
  if (person.role !== "outside" && artifact.publisherId === person.id) return "manage";
  const row = artifact.inherited.find((entry) => entry.personId === person.id);
  const held = session
    ? row?.level
    : row?.sources.map((source) => forToken(source, artifact.inWiki)).reduce<Level>(best, "view");
  const inherited = capped(held ?? "none");
  if (inherited === "manage") return "manage";
  const direct = artifact.access.find((entry) => entry.personId === person.id);
  if (direct) return capped(direct.permission);
  const role =
    person.role !== "outside" && artifact.visibility === "org" && !artifact.restricted ? "comment" : "none";
  return higher(role, inherited);
}

/** "Visibility first" in 04, ignoring deletion. Also decides who is told an artifact was deleted. */
export function seesArtifact(caller: Caller, artifact: ArtifactResource): boolean {
  if (!hasScope(caller, "read") && caller.kind !== "guest" && caller.kind !== "content") return false;
  switch (caller.kind) {
    case "person":
      return (
        effective(caller.person, artifact) !== "none" ||
        caller.sharedGuest?.links.some((link) => link.active && link.artifactId === artifact.id) === true
      );
    case "cliToken":
      return effective(caller.person, artifact, false) !== "none";
    case "orgToken":
      return (
        artifact.visibility === "org" &&
        reaches(caller, {
          id: artifact.projectId,
          restricted: artifact.restricted,
          tokenId: artifact.projectTokenId,
        })
      );
    case "guest":
      return activeLink(caller, artifact.id) !== undefined;
    case "content":
      return caller.artifactId === artifact.id;
    case "anonymous":
      return false;
  }
}

export function mayComment(caller: Caller, artifact: ArtifactResource, allowLink = true): boolean {
  if (caller.kind === "orgToken")
    return caller.projectIds?.includes(artifact.projectId) === true && hasScope(caller, "comment");
  if (caller.kind === "guest") return guestCommentLink(caller.links, artifact.id) !== undefined;
  if (
    allowLink &&
    caller.kind === "person" &&
    caller.sharedGuest &&
    guestCommentLink(caller.sharedGuest.links, artifact.id)
  ) {
    return true;
  }
  if (caller.kind === "content") return caller.caller.canComment;
  const person = personOf(caller);
  if (!person || !hasScope(caller, "comment")) return false;
  return atLeast(effective(person, artifact, caller.kind === "person"), "comment");
}

/**
 * Deciding and resolving are for people, so access an agent's token handed out (`share --invite`,
 * `--add`, `--team`) doesn't carry them until a person grants it (04). Any right to comment that a
 * person gave settles it: a role on an org-visible artifact, a direct row, or a team's.
 */
function commentOnlyFromTokenGrant(caller: Caller, artifact: ArtifactResource): boolean {
  const person = personOf(caller);
  if (!person || isAdmin(person) || artifact.publisherId === person.id) return false;
  // A role settles it only if a person gave it: an invite a token made needs an admin's confirmation.
  if (person.role !== "outside" && !person.viaToken && artifact.visibility === "org" && !artifact.restricted)
    return false;
  const direct = artifact.access.find((row) => row.personId === person.id);
  if (direct && !direct.viaToken && atLeast(direct.permission, "comment")) return false;
  const inherited = artifact.inherited.find((row) => row.personId === person.id);
  return !atLeast(inherited?.confirmed ?? "none", "comment");
}

function mayPublish(caller: Caller, artifact: ArtifactResource): boolean {
  if (!hasScope(caller, "publish")) return false;
  if (caller.kind === "orgToken") return true; // seesArtifact already checked its projects.
  const person = personOf(caller);
  if (!person) return false;
  if (isAdmin(person)) return true;
  return (
    person.role === "member" && atLeast(effective(person, artifact, caller.kind === "person"), "publish")
  );
}

/**
 * Changing a wiki page's text through its draft (13, "Actions"): a person at `edit` or above, a CLI token
 * with `edit` whose person is at `edit` by its token reading, or an organization token with `edit` that
 * reaches the project (seesArtifact checked that). Never outside a wiki.
 */
function mayEdit(caller: Caller, artifact: ArtifactResource): boolean {
  if (!artifact.inWiki || !hasScope(caller, "edit")) return false;
  if (caller.kind === "orgToken") return true;
  const person = personOf(caller);
  if (!person) return false;
  return atLeast(effective(person, artifact, caller.kind === "person"), "edit");
}

/** Publisher, admins and owner; a CLI token only as the publisher (04). */
function mayManage(caller: Caller, artifact: ArtifactResource): boolean {
  if (caller.kind === "person") return effective(caller.person, artifact) === "manage";
  return (
    caller.kind === "cliToken" &&
    caller.scopes.includes("manage") &&
    artifact.publisherId === caller.person.id
  );
}

/** The publisher and admins: a project manager can delete, which is undoable, but not erase. */
const mayPurge = (caller: Extract<Caller, { kind: "person" }>, artifact: ArtifactResource) =>
  caller.recentAuth &&
  (isAdmin(caller.person) || (artifact.publisherId === caller.person.id && mayManage(caller, artifact)));

/** A link or an outside invite would undo a restriction, so there it takes a browser and project `manage`. */
function mayShareOutside(caller: Caller, artifact: ArtifactResource) {
  if (!mayManage(caller, artifact)) return false;
  if (!artifact.restricted) return true;
  if (caller.kind !== "person") return false;
  if (isAdmin(caller.person)) return true;
  const row = artifact.inherited.find((entry) => entry.personId === caller.person.id);
  return caller.person.role === "member" && row?.level === "manage";
}

const ARTIFACT_ACTIONS = new Set<Action>(
  ACTIONS.filter((a) => a.startsWith("artifact.") || a.startsWith("data.")),
);
ARTIFACT_ACTIONS.add("thread.resolve");

function canOnArtifact(caller: Caller, action: Action, artifact: ArtifactResource): boolean {
  if (!ARTIFACT_ACTIONS.has(action)) return canOnOrg(caller, action);
  if (!seesArtifact(caller, artifact)) return false;
  const person = personOf(caller);

  if (artifact.deletedAt) {
    // Invisible to everyone, except that its deleter and admins can bring it back or purge it (04).
    const mine = person !== null && (isAdmin(person) || artifact.deletedBy === person.id);
    if (action === "artifact.delete") return mine && mayManage(caller, artifact);
    // Like undelete, purge needs the role today, not just having deleted it as an admin once.
    if (action === "artifact.purge") return mine && caller.kind === "person" && mayPurge(caller, artifact);
    return false;
  }

  const writable = artifact.archivedAt === null;
  switch (action) {
    case "artifact.read":
      return true;
    case "artifact.comment":
      return writable && mayComment(caller, artifact);
    case "thread.resolve":
    case "artifact.decide":
      return (
        writable &&
        caller.kind === "person" &&
        mayComment(caller, artifact, false) &&
        !commentOnlyFromTokenGrant(caller, artifact)
      );
    case "artifact.publish":
      return writable && mayPublish(caller, artifact);
    case "artifact.cover":
      return writable && (mayPublish(caller, artifact) || mayEdit(caller, artifact));
    case "artifact.edit":
      return writable && mayEdit(caller, artifact);
    case "artifact.accept":
      return (
        writable &&
        caller.kind === "person" &&
        mayEdit(caller, artifact) &&
        !commentOnlyFromTokenGrant(caller, artifact)
      );
    case "artifact.maintain":
      return writable && artifact.inWiki && caller.kind === "person" && mayManage(caller, artifact);
    case "artifact.manage":
    case "artifact.share":
    case "artifact.archive":
    case "artifact.delete":
      return mayManage(caller, artifact);
    case "artifact.share_outside":
      return mayShareOutside(caller, artifact);
    case "artifact.purge":
      return caller.kind === "person" && mayPurge(caller, artifact);
    case "data.read":
      return hasScope(caller, "data") || caller.kind === "guest" || caller.kind === "content";
    case "data.write":
      return (
        caller.kind !== "orgToken" &&
        writable &&
        (hasScope(caller, "data") || caller.kind === "guest" || caller.kind === "content") &&
        mayComment(caller, artifact)
      );
    case "data.export":
      return (
        hasScope(caller, "data") && person !== null && (isAdmin(person) || artifact.publisherId === person.id)
      );
    default:
      return false;
  }
}

/** Leads run their own team's membership, in a browser, and only while they're members and up. */
function canOnTeam(caller: Caller, action: Action, team: TeamResource): boolean {
  if (action !== "team.members") return canOnOrg(caller, action);
  if (caller.kind !== "person") return false;
  const { person } = caller;
  return isAdmin(person) || (isMemberOrUp(person) && team.leadIds.includes(person.id));
}

/** A person's level on a project, after the role cap. */
function onProject(person: CallerPerson, project: ProjectResource): Standing {
  const held = project.grants.find((row) => row.personId === person.id)?.level ?? "none";
  return person.role === "member" ? held : low(held);
}

/**
 * Who can see that a project exists. People added to one artifact, and its publishers, aren't here:
 * they see those artifacts, and the project stays out of reach.
 */
export function seesProject(caller: Caller, project: ProjectResource): boolean {
  if (caller.kind === "orgToken") return reaches(caller, project) && hasScope(caller, "read");
  const person = personOf(caller);
  if (!person || !hasScope(caller, "read")) return false;
  if (isAdmin(person) || onProject(person, project) !== "none") return true;
  return !project.restricted && person.role !== "outside";
}

function canOnProject(caller: Caller, action: Action, project: ProjectResource): boolean {
  const person = personOf(caller);
  const manages = person !== null && (isAdmin(person) || onProject(person, project) === "manage");
  switch (action) {
    case "project.read":
      return seesProject(caller, project);
    case "project.publish":
      if (caller.kind === "orgToken")
        return (
          reaches(caller, project) &&
          (caller.scopes.includes("org") ||
            (project.kind === "wiki" &&
              caller.projectIds?.includes(project.id) === true &&
              caller.scopes.includes("publish")))
        );
      if (!person || !hasScope(caller, "publish")) return false;
      if (isAdmin(person)) return true;
      return (
        person.role === "member" && (!project.restricted || atLeast(onProject(person, project), "publish"))
      );
    case "project.access.read":
      return manages && hasScope(caller, "read");
    case "project.access.write":
    case "project.update":
      return manages && caller.kind === "person";
    default:
      return false;
  }
}

function canOnOrg(caller: Caller, action: Action): boolean {
  const person = personOf(caller);
  const admin = person !== null && isAdmin(person);
  const session = caller.kind === "person";
  switch (action) {
    case "team.read":
      return person !== null && isMemberOrUp(person) && hasScope(caller, "read");
    case "people.search":
      return session && isMemberOrUp(caller.person);
    case "team.manage":
      return session && admin;
    case "account.read":
      return person !== null;
    case "account.manage":
      return session;
    case "profile.manage":
      return (
        session ||
        (caller.kind === "guest" && caller.links.some((link) => link.active && !link.artifactDeleted))
      );
    case "deleted.read":
      return session || (caller.kind === "cliToken" && caller.scopes.includes("manage"));
    case "home.read":
    case "project.list":
    case "project.read":
    case "brand.read":
      return (person !== null || caller.kind === "orgToken") && hasScope(caller, "read");
    case "brand.propose":
      // Proposing changes nothing, and an agent is who usually does it (SPEC 8).
      return (
        person !== null && ["owner", "admin", "member"].includes(person.role) && hasScope(caller, "publish")
      );
    case "project.create":
      if (caller.kind === "orgToken") return caller.scopes.includes("org");
      return (
        person !== null && ["owner", "admin", "member"].includes(person.role) && hasScope(caller, "publish")
      );
    case "org.read":
    case "people.read":
      return admin && hasScope(caller, "read");
    case "people.invite":
      return admin && hasScope(caller, "manage");
    case "librarian.manage":
    case "librarian.logs":
      return caller.kind === "person" && caller.recentAuth && admin;
    case "org.manage":
    case "people.manage":
    case "tokens.manage":
    case "brand.apply":
      return session && admin;
    default:
      return false;
  }
}

/** The one permission check (04). Pure and total: every route uses it, and it never throws. */
export function can(caller: Caller, action: Action, resource: Resource): boolean {
  if (!(CALLER_KINDS[action] as readonly Caller["kind"][]).includes(caller.kind)) return false;
  if (resource.type === "artifact") return canOnArtifact(caller, action, resource);
  if (resource.type === "team") return canOnTeam(caller, action, resource);
  if (resource.type === "project") return canOnProject(caller, action, resource);
  return canOnOrg(caller, action);
}

/** What a person could do after signing in again: the actions that want a recent sign-in ask this (04). */
export const canAfterReauth = (caller: Caller, action: Action, resource: Resource) =>
  can(caller.kind === "person" ? { ...caller, recentAuth: true } : caller, action, resource);

/** Admins and owners: who runs the deployment, and who loses what they issued on leaving that role. */
export const runsTheOrg = (person: { role: CallerPerson["role"] }) =>
  person.role === "owner" || person.role === "admin";

/** Only an owner touches an owner, or an admin could take the deployment over (03, "People"). */
export const mayTouchRole = (actor: CallerPerson, role: CallerPerson["role"]) =>
  role !== "owner" || actor.role === "owner";

/**
 * What a token mustn't do with `people.invite`, because it would mint itself a browser session (04, "What
 * no token can do"): invite above member or reviewer, put anyone in a team, or reset the password of an
 * admin, an owner, itself, or anyone leading a team or managing a project.
 */
export const tokenLimits = {
  invites: (caller: Caller, role: string) =>
    caller.kind === "person" || role === "member" || role === "reviewer",
  joinsTeams: (caller: Caller, teamIds: string[] | null | undefined) =>
    caller.kind === "person" || !teamIds?.length,
  resets: (
    caller: Caller,
    target: { id: string; role: CallerPerson["role"]; leadsTeam: boolean; managesProject: boolean },
  ) =>
    caller.kind === "person" ||
    !(
      target.role === "owner" ||
      target.role === "admin" ||
      target.leadsTeam ||
      target.managesProject ||
      (caller.kind === "cliToken" && target.id === caller.person.id)
    ),
};
