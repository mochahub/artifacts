/**
 * The doc store (16): types, where a version came from, the thread an artifact's comments go back to,
 * and the protocol between the server and the T3 connector. Behaviour is in
 * docs/implementation/16-doc-store.md.
 */
import { z } from "zod";
import {
  ARTIFACT_TYPES,
  type ArtifactType,
  type DELIVERY_KINDS,
  type DELIVERY_STATUSES,
  JOB_KINDS,
  JOB_STATES,
  type PAGE_KINDS,
  RUN_GOAL_MAX,
  SOURCE_NOTE_MAX,
} from "./constants.ts";

export const ArtifactTypeSchema = z.enum(ARTIFACT_TYPES);

/**
 * The type an artifact shows when nobody set one, from its pages: the one-time migration stores this, and
 * reads fall back to it. A plain page (prototypes only) has none.
 */
export function typeOfPages(
  kinds: readonly (typeof PAGE_KINDS)[number][],
  opts: { board?: boolean } = {},
): ArtifactType | null {
  if (opts.board) return "whiteboard";
  if (kinds.includes("deck")) return "slides";
  if (kinds.includes("article")) return "docs";
  if (kinds.includes("canvas") || kinds.includes("gallery")) return "design";
  return null;
}

const Id = z.string().min(1).max(200);
/** A T3 thread on one machine. `environmentId` names the machine (its T3 environment). */
export const T3Ref = z.strictObject({
  environmentId: Id,
  threadId: Id,
});
export type T3Ref = z.infer<typeof T3Ref>;

/**
 * What made a version, recorded at publish. The CLI fills it from its environment
 * (`T3CODE_THREAD_ID`, walked up to the root thread); MCP callers pass it. Untrusted: it only routes.
 */
export const Origin = z.strictObject({
  harness: z.string().max(40).optional(),
  t3: T3Ref.extend({ title: z.string().max(200).optional() }).optional(),
  repo: z.string().max(300).optional(),
  branch: z.string().max(200).optional(),
});
export type Origin = z.infer<typeof Origin>;

/** The thread an artifact's comments go to. Set by a publish, a person, or the router. */
export const ArtifactHome = T3Ref.extend({
  title: z.string().max(200).optional(),
  setBy: z.enum(["publish", "person", "router", "start"]),
  setAt: z.string(),
  personId: z.string().uuid().optional(),
});
export type ArtifactHome = z.infer<typeof ArtifactHome>;

/** Doc-store properties on an item (16, "Library"). */
export const Properties = z.strictObject({
  status: z.string().trim().min(1).max(40).optional(),
  ownerId: z.string().uuid().optional(),
  /** A calendar date, `YYYY-MM-DD`: a review or due date. */
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
export type Properties = z.infer<typeof Properties>;

// The T3 connector

export const ConnectorProject = z.strictObject({
  id: Id,
  name: z.string().max(200),
  /** Shown to the person who owns the connector only. */
  path: z.string().max(500).optional(),
});
export type ConnectorProject = z.infer<typeof ConnectorProject>;

/** A thread the connector reports, for the "Where comments go" picker. Titles only, never messages. */
export const ConnectorThread = z.strictObject({
  threadId: Id,
  projectId: Id,
  title: z.string().max(200),
  settled: z.boolean(),
  status: z.string().max(40),
  updatedAt: z.string(),
  parentThreadId: Id.nullable().optional(),
  repo: z.string().max(300).optional(),
});
export type ConnectorThread = z.infer<typeof ConnectorThread>;

/** `POST /api/connectors`: the connector says who it is. Idempotent by environment id. */
export const ConnectorRegister = z.strictObject({
  environmentId: Id,
  label: z.string().trim().min(1).max(60),
  platform: z.string().max(40),
  version: z.string().max(40),
  projects: z.array(ConnectorProject).max(200),
  threads: z.array(ConnectorThread).max(100).default([]),
});
export type ConnectorRegister = z.infer<typeof ConnectorRegister>;

export type Connector = {
  id: string;
  environmentId: string;
  label: string;
  platform: string;
  version: string;
  /** Artifacts origin used for the last heartbeat, if recorded. */
  serverOrigin?: string | null;
  projects: ConnectorProject[];
  online: boolean;
  lastSeenAt: string;
  /** It can run jobs (17): its `artifacts` is new enough. Absent from older servers. */
  runsJobs?: boolean;
  /** Jobs go here before the person's other machines. */
  first?: boolean;
};

/** The agent a job's session runs, as T3's `--provider`, `--model` and `--option` take it. */
export type JobAgent = { provider: string; model: string; options: Record<string, string> };

/** What the connector is asked to do. The server writes `message`; the connector adds a server selection hint when needed. */
export type DeliveryJob = {
  id: string;
  kind: (typeof DELIVERY_KINDS)[number];
  artifact: {
    id: string;
    project: string;
    slug: string;
    title: string;
    url: string;
    type: ArtifactType | null;
  };
  /** Comment destination. Older servers could also send a null target for their router. */
  target: T3Ref | null;
  message: string;
  claim?: string;
  /**
   * Where to start a new thread: a `start`, or a job (17). `t3ProjectId: null` is the connector's own
   * project. A job that joins a session has a `target` too, and starts only if that session is gone.
   */
  start?: { t3ProjectId: string | null; title: string; agent?: JobAgent };
  /** For the router: what it may weigh. Never comment text. */
  route?: { repo: string | null; summary: string | null; candidates: ConnectorThread[] };
};

/** `POST /api/connectors/:id/deliveries/:delivery`: what happened. */
export const DeliveryResult = z.discriminatedUnion("outcome", [
  z.strictObject({
    outcome: z.literal("sent"),
    claim: z.iso.datetime().optional(),
    target: T3Ref,
    /** T3's word for it: started now, or queued behind a running turn. */
    delivery: z.enum(["started", "queued"]),
    link: z.string().url().max(500).optional(),
    title: z.string().max(200).optional(),
    routedBy: z.enum(["home", "router", "person", "start"]),
  }),
  z.strictObject({
    outcome: z.literal("ask"),
    claim: z.iso.datetime().optional(),
    candidates: z
      .array(z.strictObject({ threadId: Id, title: z.string().max(200), reason: z.string().max(300) }))
      .max(3),
    reason: z.string().max(300),
  }),
  z.strictObject({
    outcome: z.literal("failed"),
    claim: z.iso.datetime().optional(),
    error: z.string().max(1000),
    retry: z.boolean(),
  }),
]);
export type DeliveryResult = z.infer<typeof DeliveryResult>;

/** What the viewer shows in an artifact's corner sheet (16, "Comments go to"). */
export type DeliveryState = {
  home: (ArtifactHome & { link: string | null; machine: string | null; online: boolean }) | null;
  connected: boolean;
  disabled: boolean;
  starting: boolean;
  /** Members' comments not sent yet, and when they go. `hold`: only Send now sends them. */
  pending: {
    id: string;
    count: number;
    readyAt: string;
    hold: boolean;
    status: (typeof DELIVERY_STATUSES)[number];
  } | null;
  /** Guests' comments, waiting for a member. */
  held: { id: string; count: number } | null;
  asking: { id: string; candidates: { threadId: string; title: string; reason: string }[] } | null;
  last: {
    status: (typeof DELIVERY_STATUSES)[number];
    at: string;
    link: string | null;
    title: string | null;
    machine: string | null;
    delivery: "started" | "queued" | null;
  } | null;
};

// Agent jobs (17)

/** A job as the viewer shows it. The server works out `state`; nobody stores it. */
export const AgentJob = z.object({
  id: z.string(),
  kind: z.enum(JOB_KINDS),
  state: z.enum(JOB_STATES),
  /** Where it runs, or the first machine it waits for. Only for the person who asked, as `link` and `error`. */
  machine: z.string().nullable(),
  /** The T3 session, once it started. */
  link: z.string().nullable(),
  /** What was asked. `delegate` only. */
  goal: z.string().nullable(),
  /** The Delegate run, once a machine took the job. */
  run: z.string().nullable(),
  by: z.string(),
  mine: z.boolean(),
  at: z.string(),
  /** One plain sentence, for `failed`. */
  error: z.string().nullable(),
});
export type AgentJob = z.infer<typeof AgentJob>;

/** `POST /api/artifacts/:id/jobs`. */
export const StartJob = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("delegate"), goal: z.string().trim().min(1).max(RUN_GOAL_MAX) }),
  z.strictObject({ kind: z.literal("source") }),
]);
export type StartJob = z.infer<typeof StartJob>;

/** The `source` field of `POST /api/wikis/:slug/sources`. A file's bytes come beside it, as `file`. */
export const AddSource = z.strictObject({
  /** Made by the client. It becomes the job's id, so a retry adds nothing. */
  id: z.uuid(),
  kind: z.enum(["link", "text", "file"]),
  /** For a link: http or https, no credentials. */
  url: z.string().trim().max(2000).optional(),
  text: z.string().optional(),
  title: z.string().trim().max(120).optional(),
  note: z.string().trim().max(SOURCE_NOTE_MAX).optional(),
  /** Text or a file that came from outside. A link always counts as outside. */
  outside: z.boolean().optional(),
});
export type AddSource = z.infer<typeof AddSource>;

/** `POST /api/wikis/:slug/sources`: the page made for it, and its job. */
export type SourceAdded = {
  id: string;
  project: string;
  slug: string;
  title: string;
  url: string;
  job: AgentJob;
};

/** `POST /api/start`: a tile's "Start in T3". */
export const StartRequest = z.strictObject({
  type: ArtifactTypeSchema.nullable(),
  prompt: z.string().trim().min(1).max(4000),
  /** The space (project slug) to save into. */
  project: z.string().max(40),
  connectorId: z.string().uuid(),
  t3ProjectId: Id,
});
export type StartRequest = z.infer<typeof StartRequest>;

/** The single share link (16, "Sharing"). */
export type ShareLinkState = {
  /** `url` is null when the stored link can't be read any more: it still opens, and a reset replaces it. */
  link: { url: string | null; permission: "view" | "comment"; expiresAt: string | null } | null;
  /** Older links made before one-link sharing. They still work and can be revoked, never shown. */
  legacy: { id: string; permission: string; expiresAt: string | null }[];
};
