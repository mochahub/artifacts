import "./jobs.css";
import type { AgentJob, Connector, Run, StartJob } from "@artifacts/schema";
import { RUN_GOAL_MAX } from "@artifacts/schema/constants";
import { useSignal } from "@preact/signals";
import { Pencil } from "lucide-preact";
import { ApiFailure, message, post } from "../api.ts";
import { useKeyboardInset } from "../components/keyboard.ts";
import { Sheet } from "../components/sheet.tsx";
import { usePoll } from "../poll.ts";
import { AGENT, bannerOf, placeFor } from "./copy.ts";
import { isOpen } from "./open.ts";

export type DelegateProps = {
  artifactId: string;
  placeholder: string;
  onClose(): void;
  onStarted(job: AgentJob): void;
};
export type BannerProps = {
  artifactId: string;
  job: AgentJob | null;
  run: Run | null;
  verb: "Typing" | "Drawing";
  canAccept: boolean;
  /** After a cancel, a stop or another try: read the page's state again. */
  onChanged(): void;
  onError(text: string): void;
};

const startDelegate = (artifactId: string, goal: string) =>
  post<AgentJob>(`/api/artifacts/${artifactId}/jobs`, { kind: "delegate", goal } satisfies StartJob);

export function DelegateSheet({ artifactId, placeholder, onClose, onStarted }: DelegateProps) {
  const machines = usePoll<Connector[]>("/api/connectors", 15_000, { fresh: true });
  useKeyboardInset();
  const goal = useSignal("");
  const busy = useSignal(false);
  const error = useSignal<string | null>(null);
  // The machines changed between the list and the press.
  const unplaced = useSignal(false);
  const place = placeFor(machines.data.value);
  const agents = (!machines.loading && !place.start) || unplaced.value;
  return (
    <Sheet title={`What should ${AGENT} do?`} onClose={onClose}>
      <form
        class="job-form"
        onSubmit={(event) => {
          event.preventDefault();
          const asked = goal.value.trim();
          if (!asked || agents) return;
          busy.value = true;
          error.value = null;
          startDelegate(artifactId, asked).then(onStarted, (failure) => {
            busy.value = false;
            error.value = message(failure);
            unplaced.value =
              failure instanceof ApiFailure &&
              ["no_machine", "old_connector"].includes(String(failure.details.reason));
          });
        }}
      >
        <textarea
          class="field"
          aria-label="What should the agent do"
          placeholder={placeholder}
          rows={3}
          maxLength={RUN_GOAL_MAX}
          value={goal.value}
          onInput={(event) => {
            goal.value = event.currentTarget.value;
          }}
        />
        {!unplaced.value && <p class="ss">{machines.loading ? "Checking your machines…" : place.text}</p>}
        {error.value && (
          <p class="err" role="alert">
            {error.value}
          </p>
        )}
        {agents ? (
          <a class="btn soft" href="/settings/agents">
            Open Settings › Agents
          </a>
        ) : (
          <button
            type="submit"
            class="btn mark"
            disabled={busy.value || machines.loading || !goal.value.trim()}
          >
            Start
          </button>
        )}
      </form>
    </Sheet>
  );
}

const WORDS = { cancel: "Cancel", stop: "Stop", retry: "Try again" } as const;

export function JobBanner({ artifactId, job, run, verb, canAccept, onChanged, onError }: BannerProps) {
  const busy = useSignal(false);
  const banner = bannerOf(job, run, verb, canAccept);
  if (!banner) return null;
  const { action, goal, link, text } = banner;
  const act = () => {
    busy.value = true;
    const work =
      action === "retry"
        ? startDelegate(artifactId, goal ?? "")
        : post(isOpen(job) ? `/api/jobs/${job.id}/cancel` : `/api/runs/${run?.id}/cancel`);
    work
      .catch((failure) => onError(message(failure)))
      .then(() => {
        busy.value = false;
        onChanged();
      });
  };
  return (
    <div class="lockline job-line">
      <Pencil />
      <div class="grow">
        <div role="status">{text}</div>
        {goal && <div class="ss job-goal">{goal}</div>}
      </div>
      {(link || (action && (action !== "retry" || goal))) && (
        <div class="job-acts">
          {link && (
            <a class="btn soft fit" href={link} target="_blank" rel="noreferrer">
              Open in T3
            </a>
          )}
          {action && (action !== "retry" || goal) && (
            <button type="button" class="btn soft fit" disabled={busy.value} onClick={act}>
              {WORDS[action]}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
