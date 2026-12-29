import type { AgentJob, Connector, Run, WikiPage } from "@artifacts/schema";
import { AGENT_JOB } from "@artifacts/schema/constants";
import { agentShort, plural } from "../format.ts";

/** What people read about an agent job (17, "Viewer"). Only words: delegate.tsx and the wiki draw them. */
export const AGENT = "Claude";

/** A machine's name is only for its owner, so anyone else reads "a machine". */
const waitsFor = (job: AgentJob) =>
  job.state === "waiting"
    ? `Waiting for ${job.machine ?? "a machine"}`
    : `Starting on ${job.machine ?? "a machine"}`;

export type Banner = {
  text: string;
  goal: string | null;
  link: string | null;
  action: "cancel" | "stop" | "retry" | null;
};

/** The page's job first, then a run an agent started by itself. `verb` is what takes the pen back here. */
export function bannerOf(
  job: AgentJob | null | undefined,
  run: Run | null | undefined,
  verb: "Typing" | "Drawing",
  canAccept: boolean,
): Banner | null {
  const goal = job?.goal ?? null;
  const mayEnd = !!job && (job.mine || canAccept);
  if (job?.state === "waiting" || job?.state === "starting") {
    // Its run can exist before the session does, and then typing ends it already.
    const text = `${waitsFor(job)}.${run ? ` ${verb} cancels it.` : ""}`;
    return { text, goal, link: null, action: mayEnd ? "cancel" : null };
  }
  if (job?.state === "working")
    return {
      text: `${AGENT} has the pen. ${verb} takes it back.`,
      goal,
      link: job.link,
      action: mayEnd ? "stop" : null,
    };
  if (run)
    return {
      text: `${agentShort(run.agent ?? AGENT)} has the pen. ${verb} takes it back.`,
      goal: run.goal,
      link: null,
      action: "stop",
    };
  if (job?.state === "stopped")
    return { text: `${AGENT} stopped before finishing.`, goal, link: job.link, action: "retry" };
  if (job?.state === "failed")
    return { text: job.error ?? `${AGENT} couldn't start.`, goal, link: null, action: "retry" };
  return null;
}

export type Standing = { text: string; link: string | null; action: "File it" | "Try again" | null };

/** Where a source stands. Null from a server that doesn't say. */
export function standingOf({ job, citedBy }: Pick<WikiPage, "job" | "citedBy">): Standing | null {
  const cited =
    citedBy === undefined
      ? null
      : citedBy > 0
        ? `Cited by ${plural(citedBy, "page")}`
        : "No page cites it yet";
  switch (job?.state) {
    case "waiting":
    case "starting":
      return { text: waitsFor(job), link: null, action: null };
    case "working":
      return { text: `${AGENT} is filing it`, link: job.link, action: null };
    case "stopped":
      return { text: `${AGENT} stopped before finishing`, link: job.link, action: "Try again" };
    case "failed":
      return { text: job.error ?? `${AGENT} couldn't start`, link: null, action: "Try again" };
    case "done":
      return { text: cited ? `Done. ${cited}` : "Done", link: job.link, action: null };
    default:
      return cited ? { text: cited, link: null, action: citedBy ? null : "File it" } : null;
  }
}

export type Place = { start: boolean; text: string };

/** Where a Delegate job would run. The server decides again when it's asked (17, "Placement"). */
export function placeFor(machines: Connector[] | null): Place {
  const starts = (where: string) =>
    `Starts a T3 session on ${where}, with ${AGENT_JOB.label}. You review what it changes.`;
  // The list didn't load: the server still knows.
  if (!machines) return { start: true, text: starts("your machine") };
  const [any] = machines;
  if (!any) return { start: false, text: "Connect T3 on one of your machines first." };
  // The list comes in the order the server tries them (17, "Placement").
  const able = machines.filter((machine) => machine.runsJobs);
  const to = able.find((machine) => machine.online) ?? able[0];
  if (!to)
    return {
      start: false,
      text: `Update Artifacts on ${any.label} first: run artifacts upgrade there and restart the connector.`,
    };
  const offline = to.online ? "" : ` ${to.label} is offline. It starts when it's back.`;
  // The server also checks that agents there can edit this page, which only it knows.
  const other =
    able.length > 1
      ? " If agents there can't edit this page, it goes to another of your machines that can."
      : "";
  return { start: true, text: `${starts(to.label)}${offline}${other}` };
}
