import { basename, resolve } from "node:path";
import { ConnectorProject, ConnectorThread } from "@artifacts/schema";
import { z } from "zod";
import { gitRepo } from "../git.ts";
import { T3Error, type T3Runner, t3Position } from "./runner.ts";

const RawThread = ConnectorThread.omit({ repo: true })
  .extend({
    pendingBackgroundTasks: z.unknown().optional(),
    blockedOnThreadWait: z.unknown().optional(),
  })
  .strip();
const ThreadListing = z.array(RawThread);
export type LocalProject = ConnectorProject & { repo?: string };

/**
 * T3 reports `completed` when a turn ends while background tasks or thread waits are still pending (17).
 * Normalize those to `running` so the server never settles an active job early.
 */
export function normalizeThreadStatus(thread: {
  status: string;
  pendingBackgroundTasks?: unknown;
  blockedOnThreadWait?: unknown;
}): string {
  const pending = thread.pendingBackgroundTasks;
  const hasPending = Array.isArray(pending)
    ? pending.length > 0
    : typeof pending === "number"
      ? pending > 0
      : Boolean(pending && typeof pending === "object" && Object.keys(pending).length > 0);
  if (hasPending || thread.blockedOnThreadWait === true) return "running";
  return thread.status;
}

function toConnectorThread(entry: z.infer<typeof RawThread>, repo?: string): ConnectorThread {
  const { pendingBackgroundTasks, blockedOnThreadWait, ...thread } = entry;
  return {
    ...thread,
    status: normalizeThreadStatus({ status: thread.status, pendingBackgroundTasks, blockedOnThreadWait }),
    ...(repo ? { repo } : {}),
  };
}

const byNewest = (left: ConnectorThread, right: ConnectorThread) =>
  right.updatedAt.localeCompare(left.updatedAt);
const runningFirst = (left: ConnectorThread, right: ConnectorThread) =>
  Number(right.status === "running") - Number(left.status === "running") || byNewest(left, right);
/** How many job sessions go ahead of the person's own threads (17). */
const JOB_THREADS_FIRST = 40;

/** What T3 said about one project, and when. Without a `project`, T3 has none at that path. */
export type Listing = { at: number; project?: LocalProject; threads: ConnectorThread[] };

/**
 * The projects and threads here. Every listing starts a T3 process, so a caller that asks often keeps `listings`,
 * and a person's own project is listed again only once its listing is `maxAgeMs` old. The job project is listed
 * every time: the server learns from it how a job went (17).
 */
export async function inventory(
  run: T3Runner,
  paths: string[],
  warn: (message: string) => void,
  jobProject?: string,
  listings = new Map<string, Listing>(),
  maxAgeMs = 0,
) {
  const now = Date.now();
  const projects = new Map<string, LocalProject>();
  const jobThreads = new Map<string, ConnectorThread>();
  const otherThreads = new Map<string, ConnectorThread>();
  const resolvedJob = jobProject ? resolve(jobProject) : undefined;

  if (jobProject) {
    try {
      const listing = ThreadListing.parse(
        await run(["thread", "list", "--project", t3Position(jobProject), "--json"]),
      );
      for (const entry of listing) jobThreads.set(entry.threadId, toConnectorThread(entry));
    } catch {
      warn(`Could not list the T3 project at ${jobProject}.`);
    }
  }

  for (const path of paths) {
    if (resolvedJob && resolve(path) === resolvedJob) continue;
    let listing = listings.get(path);
    if (!listing || now - listing.at >= maxAgeMs) {
      try {
        const entries = ThreadListing.parse(
          await run(["thread", "list", "--project", t3Position(path), "--json"]),
        );
        // The command also accepts paths when a project has no threads to supply its id yet.
        const id = entries[0]?.projectId ?? path;
        const project = ConnectorProject.parse({ id, name: basename(path).slice(0, 200), path });
        const repo = gitRepo(path) ?? undefined;
        listing = {
          at: now,
          project: { ...project, repo },
          threads: entries.map((entry) => toConnectorThread(entry, repo)),
        };
        listings.set(path, listing);
      } catch (error) {
        warn(`Could not list the T3 project at ${path}.`);
        // "No such project" is an answer. After any other failure the last listing stands, and the next call asks again.
        if (error instanceof T3Error && error.kind === "missing_project") {
          listing = { at: now, threads: [] };
          listings.set(path, listing);
        }
      }
    }
    if (!listing?.project) continue;
    projects.set(listing.project.id, listing.project);
    for (const thread of listing.threads) {
      if (!jobThreads.has(thread.threadId)) otherThreads.set(thread.threadId, thread);
    }
  }
  const jobs = [...jobThreads.values()].sort(runningFirst);
  return {
    projects: [...projects.values()],
    // A heartbeat holds 100. The server learns from a job's session how the job went, so those go first, but
    // finished ones pile up, and people also pick where comments go from this list.
    threads: [
      ...jobs.slice(0, JOB_THREADS_FIRST),
      ...[...otherThreads.values()].sort(byNewest),
      ...jobs.slice(JOB_THREADS_FIRST),
    ],
    projectThreadIds: new Set(otherThreads.keys()),
  };
}
