import type { AgentJob } from "@artifacts/schema";

/** A job that isn't over. On its own, so the editors don't fetch the banner's words with it. */
export const isOpen = (job: AgentJob | null | undefined): job is AgentJob =>
  !!job && ["waiting", "starting", "working"].includes(job.state);
