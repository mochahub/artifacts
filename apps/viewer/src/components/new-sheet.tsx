import type { ArtifactType, Connector, ProjectRow, StartRequest } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { lazy } from "preact-iso";
import { message, post } from "../api.ts";
import { usePoll } from "../poll.ts";
import { CodeFailed, orFailed } from "./or-failed.tsx";
import { Select } from "./select.tsx";
import { Sheet } from "./sheet.tsx";
import { TYPES, TypeIcon, TypeTiles } from "./type-icon.tsx";

const InstallGuide = lazy(
  orFailed(() => import("./install-guide.tsx").then((module) => module.InstallGuide), CodeFailed),
);

export function NewSheet({
  initial,
  onClose,
  onStarted,
}: {
  initial: ArtifactType | null;
  onClose(): void;
  onStarted(): void;
}) {
  const type = useSignal(initial);
  const prompt = useSignal("");
  const space = useSignal("");
  const maker = useSignal("");
  const busy = useSignal(false);
  const feedback = useSignal("");
  const showGuide = useSignal(false);
  const spaces = usePoll<(ProjectRow & { canPublish?: boolean })[]>("/api/projects", 60_000);
  const remote = usePoll<{ connectors: Connector[] } | Connector[]>("/api/connectors", 60_000);
  const data = remote.data.value;
  const places = (spaces.data.value ?? []).filter((project) => project.canPublish !== false);
  const makers = (Array.isArray(data) ? data : (data?.connectors ?? []))
    .filter((connector) => connector.online)
    .flatMap((connector) =>
      connector.projects.map((project) => ({
        connector,
        project,
        key: JSON.stringify([connector.id, project.id]),
      })),
    );
  const selected = places.find(({ slug }) => slug === space.value) ?? places[0];
  const by =
    maker.value === "other" ? undefined : (makers.find(({ key }) => maker.value === key) ?? makers[0]);
  const chosen = type.value;
  const request = prompt.value.trim();
  const instructions =
    selected && chosen
      ? `Read artifacts://types/${chosen}, then create and publish this as ${chosen} in the Artifacts space "${selected.name}" (slug: ${selected.slug}).\n\n${request}`
      : "";

  async function submit() {
    if (!chosen || !selected || !request || busy.value) return;
    feedback.value = "";
    busy.value = true;
    try {
      if (by) {
        await post("/api/start", {
          type: chosen,
          project: selected.slug,
          prompt: request,
          connectorId: by.connector.id,
          t3ProjectId: by.project.id,
        } satisfies StartRequest);
        onStarted();
      } else {
        await navigator.clipboard.writeText(instructions);
        feedback.value = "Prompt copied.";
      }
    } catch (error) {
      feedback.value = message(error, by ? "Couldn't start in T3." : "Select and copy the prompt below.");
    } finally {
      busy.value = false;
    }
  }

  return (
    <Sheet title="New item" onClose={onClose}>
      {showGuide.value ? (
        <>
          <button
            type="button"
            class="btn soft"
            onClick={() => {
              showGuide.value = false;
            }}
          >
            Back to new item
          </button>
          <InstallGuide />
        </>
      ) : !chosen ? (
        <>
          <TypeTiles
            choose={(value) => {
              type.value = value;
            }}
          />
          <button
            type="button"
            class="btn soft"
            onClick={() => {
              showGuide.value = true;
            }}
          >
            Any other agent
          </button>
        </>
      ) : (
        <form
          class="library-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div class="row">
            <TypeIcon type={chosen} />
            <strong class="grow">{TYPES[chosen].label}</strong>
            <button
              type="button"
              class="btn soft"
              onClick={() => {
                type.value = null;
              }}
            >
              Change type
            </button>
          </div>
          <label>
            Prompt
            <textarea
              rows={4}
              required
              maxLength={4000}
              value={prompt.value}
              onInput={(event) => {
                prompt.value = event.currentTarget.value;
              }}
            />
          </label>
          <label for="new-item-space">
            Save to
            <Select
              id="new-item-space"
              value={selected?.slug ?? ""}
              onChange={(event) => {
                space.value = event.currentTarget.value;
              }}
            >
              {!selected && (
                <option value="">{spaces.loading ? "Loading spaces…" : "No spaces available"}</option>
              )}
              {places.map((project) => (
                <option key={project.id} value={project.slug}>
                  {project.name}
                </option>
              ))}
            </Select>
          </label>
          {makers.length > 0 && (
            <label for="new-item-maker">
              Made by
              <Select
                id="new-item-maker"
                value={by?.key ?? "other"}
                onChange={(event) => {
                  maker.value = event.currentTarget.value;
                  if (maker.value === "other") showGuide.value = true;
                }}
              >
                {makers.map(({ key, connector, project }) => (
                  <option key={key} value={key}>
                    {connector.label}, {project.name}
                  </option>
                ))}
                <option value="other">Any other agent</option>
              </Select>
            </label>
          )}
          {remote.error.value && remote.error.value.status !== 404 && (
            <p class="ss">Couldn't check T3 machines.</p>
          )}
          <button
            type="submit"
            class="btn ink"
            disabled={!selected || !request || busy.value || remote.loading}
          >
            {by ? "Start in T3" : "Copy prompt for your agent"}
          </button>
          {!by && (
            <button
              type="button"
              class="btn soft"
              onClick={() => {
                showGuide.value = true;
              }}
            >
              {makers.length ? "Connect an agent" : "Any other agent"}
            </button>
          )}
          {feedback.value && <p role="status">{feedback.value}</p>}
          {!by && feedback.value && feedback.value !== "Prompt copied." && (
            <textarea readOnly rows={5} aria-label="Prompt to copy" value={instructions} />
          )}
        </form>
      )}
    </Sheet>
  );
}
