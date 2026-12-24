import type { ArtifactCard, ProjectArtifacts, ProjectRow } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { api, del, message, post } from "../api.ts";
import { Select } from "./select.tsx";
import { Sheet } from "./sheet.tsx";

export type Folder = { id: string; name: string; parentId: string | null; position: number };
export type SpaceContents = ProjectArtifacts & {
  folders?: Folder[];
  manageFolders?: boolean;
  statuses?: string[];
};
export type SpaceRow = ProjectRow & { canPublish?: boolean };
export const spaceApi = (slug: string) => `/api/projects/${encodeURIComponent(slug)}`;

export function folderOptions(
  folders: Folder[],
  parent: string | null = null,
  prefix = "",
): { id: string; name: string }[] {
  return folders
    .filter((folder) => folder.parentId === parent)
    .flatMap((folder) => {
      const name = prefix + folder.name;
      return [{ id: folder.id, name }, ...folderOptions(folders, folder.id, `${name} / `)];
    });
}

export function MoveSheet({
  item,
  spaces,
  folders,
  onClose,
  onSaved,
}: {
  item: ArtifactCard;
  spaces: SpaceRow[];
  folders: Folder[];
  onClose(): void;
  onSaved(address: { project: string; slug: string }): void;
}) {
  const space = useSignal(item.project);
  const folder = useSignal(item.folderId ?? "");
  const otherFolders = useSignal<Folder[]>([]);
  const busy = useSignal(false);
  const loading = useSignal(false);
  const error = useSignal("");
  const choices = spaces.filter((entry) => entry.slug !== item.project && entry.canPublish !== false);
  async function selectSpace(value: string) {
    space.value = value;
    folder.value = "";
    otherFolders.value = [];
    error.value = "";
    loading.value = value !== item.project;
    if (!loading.value) return;
    try {
      const answer = await api<SpaceContents>(`${spaceApi(value)}/artifacts`);
      if (space.value === value) otherFolders.value = answer.folders ?? [];
    } catch (failure) {
      if (space.value === value) error.value = message(failure, "Couldn't load folders.");
    } finally {
      if (space.value === value) loading.value = false;
    }
  }
  async function save() {
    if (busy.value || loading.value) return;
    busy.value = true;
    error.value = "";
    try {
      const address = await api<{ project: string; slug: string }>(`/api/artifacts/${item.id}`, {
        method: "PATCH",
        json: { project: space.value, folderId: folder.value || null },
      });
      onSaved(address);
    } catch (failure) {
      error.value = message(failure);
    } finally {
      busy.value = false;
    }
  }
  return (
    <Sheet title="Move to" subtitle={item.title} onClose={onClose}>
      <form
        class="library-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label for="move-space">
          Space
          <Select
            id="move-space"
            value={space.value}
            disabled={busy.value}
            onChange={(event) => void selectSpace(event.currentTarget.value)}
          >
            <option value={item.project}>
              {spaces.find(({ slug }) => slug === item.project)?.name ?? item.project}
            </option>
            {choices.map(({ id, slug, name }) => (
              <option key={id} value={slug}>
                {name}
              </option>
            ))}
          </Select>
        </label>
        <label for="move-folder">
          Folder
          <Select
            id="move-folder"
            value={folder.value}
            disabled={loading.value || busy.value}
            onChange={(event) => {
              folder.value = event.currentTarget.value;
            }}
          >
            <option value="">Top of space</option>
            {folderOptions(space.value === item.project ? folders : otherFolders.value).map(
              ({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ),
            )}
          </Select>
        </label>
        {error.value && <p role="alert">{error.value}</p>}
        <button type="submit" class="btn ink" disabled={busy.value || loading.value}>
          Move item
        </button>
      </form>
    </Sheet>
  );
}

export function FolderSheet({
  slug,
  parent,
  folder,
  onClose,
  onSaved,
}: {
  slug: string;
  parent: string | null;
  folder?: Folder;
  onClose(): void;
  onSaved(): void;
}) {
  const name = useSignal(folder?.name ?? "");
  const removing = useSignal(false);
  const busy = useSignal(false);
  const error = useSignal("");
  const title = removing.value ? "Delete folder" : folder ? "Rename folder" : "New folder";
  async function save() {
    if (busy.value) return;
    busy.value = true;
    error.value = "";
    try {
      if (!folder) await post(`${spaceApi(slug)}/folders`, { name: name.value, parentId: parent });
      else if (removing.value) await del(`/api/folders/${folder.id}`);
      else await api(`/api/folders/${folder.id}`, { method: "PATCH", json: { name: name.value } });
      onSaved();
    } catch (failure) {
      error.value = message(failure);
    } finally {
      busy.value = false;
    }
  }
  return (
    <Sheet title={title} onClose={onClose}>
      <form
        class="library-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {removing.value ? (
          <p>Delete “{folder?.name}”? Move its items and subfolders out first.</p>
        ) : (
          <label>
            Name
            <input
              required
              maxLength={120}
              value={name.value}
              onInput={(event) => {
                name.value = event.currentTarget.value;
              }}
            />
          </label>
        )}
        {error.value && <p role="alert">{error.value}</p>}
        <button
          type="submit"
          class="btn ink"
          disabled={busy.value || (!removing.value && !name.value.trim())}
        >
          {removing.value ? "Delete folder" : folder ? "Save name" : "Create folder"}
        </button>
        {folder && !removing.value && (
          <button
            type="button"
            class="btn soft"
            disabled={busy.value}
            onClick={() => {
              removing.value = true;
            }}
          >
            Delete folder
          </button>
        )}
      </form>
    </Sheet>
  );
}
