import type { ActivityItem, ActivityKind } from "@artifacts/schema";
import { agentShort } from "./format.ts";

const VERBS: Record<ActivityKind, string> = {
  published: "published",
  restored: "restored",
  commented: "commented on",
  replied: "replied on",
  fixed: "marked a thread fixed on",
  resolved: "resolved a thread on",
  reopened: "reopened a thread on",
  approved: "approved",
  changes_requested: "requested changes on",
  archived: "archived",
  unarchived: "unarchived",
  deleted: "moved to Recently deleted:",
  undeleted: "restored",
  purged: "erased",
  version_deleted: "removed a version of",
  version_undeleted: "brought back a version of",
  version_named: "named a version of",
  shared: "shared",
  joined: "joined",
  recovered: "recovered an owner account",
  team_created: "created the team",
  team_deleted: "deleted the team",
  team_member_added: "added someone to",
  team_member_removed: "removed someone from",
  project_access_changed: "changed who has access to",
  identity_linked: "connected Google",
  checkpointed: "saved a version of",
  edited: "edited",
  suggested: "suggested a change to",
  suggestion_accepted: "accepted a suggestion on",
  suggestion_rejected: "turned down a suggestion on",
  run_started: "started an agent on",
  run_finished: "finished an agent run on",
  maintained_changed: "changed who maintains",
};

export function activityCopy(item: ActivityItem) {
  const { payload } = item;
  const title = item.artifact?.title ?? payload.title ?? payload.project ?? payload.team;
  const version = typeof payload.version === "number" && payload.version ? ` v${payload.version}` : "";
  const subject = typeof title === "string" && title ? ` ${title}` : "";
  return {
    actor: item.agent ? agentShort(item.agent) : item.actor,
    action: `${VERBS[item.kind]}${subject}${version}`,
  };
}
