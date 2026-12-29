import { setTimeout } from "node:timers/promises";
import { type Connector, ConnectorRegister, type DeliveryJob, type DeliveryResult } from "@artifacts/schema";
import { ApiCallError, type Client } from "../client.ts";
import { VERSION } from "../version.ts";
import { type DeliveryHandlerOptions, deliveryHandler } from "./deliveries.ts";
import { inventory, type Listing, type LocalProject } from "./projects.ts";
import type { T3Runner } from "./runner.ts";
import type { ConnectorState } from "./state.ts";

const defaultHeartbeatMs = 60_000;
/** Listing every project on every heartbeat kept 11% of a core busy on one machine and 23% on another. */
const defaultListingMs = 5 * 60_000;

function retryable(error: unknown) {
  if (!(error instanceof ApiCallError)) return true;
  const status = error.failure.status;
  return status === 408 || status === 429 || status >= 500;
}

export async function connectorLoop({
  client,
  run,
  state,
  persist,
  log,
  signal,
  heartbeatMs = defaultHeartbeatMs,
  listingMs = defaultListingMs,
  jobProjectDir,
  defaultServer,
}: {
  client: Client;
  run: T3Runner;
  state: ConnectorState;
  persist: () => void;
  log: (message: string) => void;
  signal: AbortSignal;
  heartbeatMs?: number;
  /** How old the listing of a person's own project may get. */
  listingMs?: number;
} & DeliveryHandlerOptions) {
  let projects: LocalProject[] = [];
  let threadIds = new Set<string>();
  const handle = deliveryHandler(run, state, persist, { jobProjectDir, defaultServer });
  const listings = new Map<string, Listing>();
  const look = async (maxAgeMs: number) => {
    const current = await inventory(run, state.projects, log, state.jobProject, listings, maxAgeMs);
    projects = current.projects;
    threadIds = current.projectThreadIds;
    return current;
  };
  const register = async () => {
    const current = await look(listingMs);
    if (signal.aborted) return;
    const connector = await client.post<Connector>(
      "/api/connectors",
      ConnectorRegister.parse({
        environmentId: state.environmentId,
        label: state.label,
        platform: process.platform,
        version: VERSION,
        projects: current.projects.map(({ repo: _repo, ...project }) => project),
        threads: current.threads.filter(({ threadId }) => threadId !== state.routerThreadId).slice(0, 100),
      }),
    );
    if (state.connectorId !== connector.id) {
      state.connectorId = connector.id;
      persist();
    }
  };

  let heartbeat: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let heartbeatFailure: unknown;
  let delay = 1000;
  // Hold a T3 receipt until the server accepts it, so a retry of the report never repeats the T3 action.
  let pending: { path: string; result: DeliveryResult } | undefined;
  let jobs: DeliveryJob[] = [];
  try {
    while (!signal.aborted) {
      try {
        if (!timer) {
          await register();
          if (signal.aborted) break;
          log(`Connected to ${state.server} as ${state.label}.`);
          timer = setInterval(() => {
            if (heartbeat || signal.aborted || heartbeatFailure) return;
            heartbeat = register()
              .catch((error) => {
                log(`Connector heartbeat failed: ${(error as Error).message}`);
                if (!retryable(error)) heartbeatFailure = error;
              })
              .finally(() => {
                heartbeat = undefined;
              });
          }, heartbeatMs);
        }
        if (heartbeatFailure) throw heartbeatFailure;
        const path = `/api/connectors/${encodeURIComponent(state.connectorId ?? "")}/deliveries`;
        if (!pending && jobs.length === 0) {
          jobs = await client.get<DeliveryJob[]>(`${path}?wait=25&jobs=1`);
          delay = 1000;
        }
        if (!pending) {
          const job = signal.aborted ? undefined : jobs.shift();
          if (!job) continue;
          // The router (older servers) may only pick a session listed here, so one that just started must be.
          if (job.kind === "comments" && !job.target) await look(0);
          const result = await handle(job, projects, threadIds);
          pending = {
            path: `${path}/${encodeURIComponent(job.id)}`,
            result: { ...result, claim: job.claim },
          };
        }
        await client.post(pending.path, pending.result);
        pending = undefined;
        delay = 1000;
      } catch (error) {
        if (!retryable(error)) {
          // A delivery can be removed while a T3 command is running.
          if (pending && error instanceof ApiCallError && [404, 409, 410].includes(error.failure.status)) {
            pending = undefined;
            continue;
          }
          throw error;
        }
        log(`Connector request failed: ${(error as Error).message}`);
        if (!signal.aborted) await setTimeout(delay, undefined, { signal }).catch(() => {});
        delay = Math.min(delay * 2, 30_000);
      }
    }
  } finally {
    clearInterval(timer);
    await heartbeat;
  }
}
