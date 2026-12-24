import type { Artifact, ArtifactType } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { useLocation } from "preact-iso";
import { api, message } from "../api.ts";
import { artifactHref } from "../paths.ts";
import { usePoll } from "../poll.ts";
import { me } from "../session.ts";
import { folderOptions, MoveSheet, type SpaceContents, type SpaceRow, spaceApi } from "./library-folders.tsx";
import { Select } from "./select.tsx";
import { Sheet } from "./sheet.tsx";
import { starred, toggleStar } from "./starred.ts";
import { TYPES } from "./type-icon.tsx";

/** Nothing to read is no row: these can't be set here. */
const Row = ({ label, value }: { label: string; value?: string | null }) =>
  value ? (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  ) : null;

export function DetailsRows({ artifact, onChanged }: { artifact: Artifact; onChanged(): void }) {
  const { route } = useLocation();
  const editing = useSignal<"rename" | "move" | null>(null);
  const title = useSignal(artifact.title);
  const error = useSignal("");
  const busy = useSignal(false);
  const space = usePoll<SpaceContents>(`${spaceApi(artifact.project)}/artifacts`, 60_000);
  const spaces = usePoll<SpaceRow[]>(editing.value === "move" ? "/api/projects" : null, 60_000);
  const folders = space.data.value?.folders ?? [];
  const canPublish = artifact.permissions.publish ?? artifact.permissions.manage;
  const patch = async (json: { title: string } | { type: ArtifactType | null }) => {
    if (busy.value) return;
    busy.value = true;
    error.value = "";
    try {
      await api(`/api/artifacts/${artifact.id}`, { method: "PATCH", json });
      editing.value = null;
      onChanged();
    } catch (failure) {
      error.value = message(failure);
    } finally {
      busy.value = false;
    }
  };
  const typeName = artifact.type ? TYPES[artifact.type].label : "Plain page";
  const status = artifact.properties?.status ?? (artifact.latestVersion === 0 ? "Being made" : null);
  return (
    <>
      <dl class="library-details">
        <dt>
          <label for={canPublish ? "artifact-details-type" : undefined}>Type</label>
        </dt>
        <dd>
          {canPublish ? (
            <Select
              id="artifact-details-type"
              value={artifact.type ?? ""}
              disabled={busy.value}
              onChange={(event) => void patch({ type: (event.currentTarget.value as ArtifactType) || null })}
            >
              <option value="">Plain page</option>
              {Object.entries(TYPES).map(([value, { label }]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          ) : (
            typeName
          )}
        </dd>
        <dt>Folder</dt>
        <dd>
          {folderOptions(folders).find(({ id }) => id === artifact.folderId)?.name ??
            (artifact.folderId ? "Folder" : "Top of space")}
        </dd>
        <Row label="Status" value={status} />
        <Row label="Owner" value={artifact.ownerName} />
        <Row label="Date" value={artifact.properties?.date} />
      </dl>
      {error.value && editing.value !== "rename" && <p role="alert">{error.value}</p>}
      {me.value && (
        <button type="button" class="btn soft" onClick={() => toggleStar(artifact)}>
          {starred.value.some(({ id }) => id === artifact.id) ? "Remove star" : "Star item"}
        </button>
      )}
      {canPublish && (
        <div class="row">
          <button
            type="button"
            class="btn soft"
            onClick={() => {
              title.value = artifact.title;
              error.value = "";
              editing.value = "rename";
            }}
          >
            Rename
          </button>
          <button
            type="button"
            class="btn soft"
            onClick={() => {
              editing.value = "move";
            }}
          >
            Move to
          </button>
        </div>
      )}
      {editing.value === "rename" && (
        <Sheet
          title="Rename item"
          onClose={() => {
            editing.value = null;
          }}
        >
          <form
            class="library-form"
            onSubmit={(event) => {
              event.preventDefault();
              void patch({ title: title.value });
            }}
          >
            <label>
              Title
              <input
                required
                maxLength={200}
                value={title.value}
                onInput={(event) => {
                  title.value = event.currentTarget.value;
                }}
              />
            </label>
            {error.value && <p role="alert">{error.value}</p>}
            <button class="btn ink" type="submit" disabled={busy.value || !title.value.trim()}>
              Save name
            </button>
          </form>
        </Sheet>
      )}
      {editing.value === "move" && (
        <MoveSheet
          item={artifact}
          spaces={spaces.data.value ?? []}
          folders={folders}
          onClose={() => {
            editing.value = null;
          }}
          onSaved={(address) => {
            editing.value = null;
            if (address.project !== artifact.project) {
              const before = artifactHref(artifact);
              const suffix = location.pathname.startsWith(`${before}/`)
                ? location.pathname.slice(before.length)
                : "";
              route(artifactHref(address) + suffix + location.search + location.hash, true);
            } else onChanged();
          }}
        />
      )}
    </>
  );
}
