import type { ArtifactCard } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { ChevronLeft, ChevronsUpDown, Ellipsis, Folder as FolderIcon, Search, Share } from "lucide-preact";
import { lazy, useLocation, useRoute } from "preact-iso";
import { ArtifactTile } from "../components/cards.tsx";
import { SignedIn } from "../components/guard.tsx";
import {
  type Folder,
  FolderSheet,
  MoveSheet,
  type SpaceContents,
  spaceApi,
} from "../components/library-folders.tsx";
import { Loaded, NotFound } from "../components/loaded.tsx";
import { PlaceholderTiles } from "../components/placeholder.tsx";
import { ProjectShareSheet } from "../components/share.tsx";
import { Shell } from "../components/shell.tsx";
import { TypeFilters } from "../components/type-icon.tsx";
import { usePoll } from "../poll.ts";
import { meta } from "../session.ts";
import { useTitle } from "../title.ts";

const WikiHome = lazy(() => import("../wiki/home.tsx").then((m) => m.WikiHome));

const FILTERS = [
  ["all", "All"],
  ["your_turn", "Your turn"],
  ["approved", "Approved"],
  ["archived", "Archived"],
] as const;

function Project() {
  const { params } = useRoute();
  const { query: address, route } = useLocation();
  const slug = params.project ?? "";
  const type = address.type ?? "";
  const folderId = address.folder ?? null;
  const editingFolder = useSignal<Folder | null | undefined>(undefined);
  const moving = useSignal<ArtifactCard | null>(null);
  const navigate = (folder: string | null, selectedType = type) => {
    const next = new URLSearchParams();
    if (folder) next.set("folder", folder);
    if (selectedType) next.set("type", selectedType);
    route(`/${encodeURIComponent(slug)}${next.size ? `?${next}` : ""}`);
  };
  const q = useSignal("");
  const status = useSignal("all");
  const sort = useSignal("recent");
  const query = new URLSearchParams({
    q: q.value,
    status: status.value,
    sort: sort.value,
    ...(type ? { type } : {}),
  });
  const sharing = useSignal(false);
  const poll = usePoll<SpaceContents>(`${spaceApi(slug)}/artifacts?${query}`, 60_000);
  const project = poll.data.value?.project;
  const contents = poll.data.value;
  const folders = contents?.folders ?? [];
  const currentFolder = folders.find(({ id }) => id === folderId);
  const childFolders = folders.filter(({ parentId }) => parentId === folderId);
  const managing = contents?.manageFolders;
  useTitle(project?.name);
  // A project answers 404 when nothing in it is visible; never 410 (03).
  if (poll.error.value?.status === 404) return <NotFound />;
  if (!poll.loading && project?.kind === "wiki")
    return <WikiHome key={params.project} slug={params.project ?? ""} />;
  return (
    <Shell wide>
      <a class="back" href="/projects">
        <ChevronLeft />
        Library
      </a>
      <div>
        <div class="row">
          <h1 class="h1 grow">{project?.name ?? <span class="ph-line" style="width:50%;height:30px" />}</h1>
          {project?.canShare && (
            <button
              type="button"
              class="icon-btn"
              aria-label="Share"
              onClick={() => {
                sharing.value = true;
              }}
            >
              <Share />
            </button>
          )}
        </div>
        {project && (
          <div class="ss">{project.restricted ? "Restricted" : `Everyone in ${meta.value?.orgName}`}</div>
        )}
        {project?.repo && <div class="ss">{project.repo}</div>}
      </div>
      <div class="row">
        <label class="search grow">
          <Search />
          <input
            placeholder={`Find in ${project?.name ?? "this space"}`}
            aria-label="Find in this space"
            value={q.value}
            onInput={(e) => {
              q.value = e.currentTarget.value;
            }}
          />
        </label>
        <label class="sort">
          <select
            aria-label="Sort"
            value={sort.value}
            onChange={(e) => {
              sort.value = e.currentTarget.value;
            }}
          >
            <option value="recent">Recent</option>
            <option value="name">Name</option>
          </select>
          <ChevronsUpDown />
        </label>
      </div>
      <TypeFilters value={type} choose={(value) => navigate(folderId, value)} />
      <fieldset class="type-filters" aria-label="Filter by status">
        {[
          ...FILTERS,
          ...(contents?.statuses ?? []).map((value) => [`property:${value}`, value] as const),
        ].map(([value, label]) => (
          <button
            type="button"
            key={value}
            aria-pressed={status.value === value}
            onClick={() => {
              status.value = value;
            }}
          >
            {label}
          </button>
        ))}
      </fieldset>
      <div class="row">
        {currentFolder && (
          <button type="button" class="btn soft" onClick={() => navigate(currentFolder.parentId)}>
            <ChevronLeft /> Back to parent
          </button>
        )}
        <h2 class="gh grow">{currentFolder?.name ?? "Folders"}</h2>
        {managing && (
          <button
            type="button"
            class="btn soft"
            onClick={() => {
              editingFolder.value = null;
            }}
          >
            New folder
          </button>
        )}
      </div>
      {childFolders.length > 0 && (
        <div class="group">
          {childFolders.map((folder) => (
            <div class="library-entry" key={folder.id}>
              <button type="button" class="library-folder grow" onClick={() => navigate(folder.id)}>
                <FolderIcon /> {folder.name}
              </button>
              {managing && (
                <button
                  type="button"
                  class="icon-btn"
                  aria-label={`Edit folder ${folder.name}`}
                  onClick={() => {
                    editingFolder.value = folder;
                  }}
                >
                  <Ellipsis />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <Loaded from={[poll]} value={contents?.artifacts} placeholder={<PlaceholderTiles />}>
        {(artifacts) => {
          const filtered = artifacts.filter(
            (card) => (card.folderId ?? null) === folderId || (folderId === null && !!q.value),
          );
          return (
            <>
              <h2 class="gh">Items</h2>
              <div class="grid" aria-busy={poll.loading}>
                {filtered.map((card) => (
                  <div class="library-item" key={card.id}>
                    <ArtifactTile card={card} />
                    {managing && (
                      <button
                        type="button"
                        class="btn soft"
                        aria-label={`Move ${card.title}`}
                        onClick={() => {
                          moving.value = card;
                        }}
                      >
                        Move to
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {filtered.length === 0 && !poll.loading && <div class="empty">Nothing here.</div>}
            </>
          );
        }}
      </Loaded>
      {editingFolder.value !== undefined && (
        <FolderSheet
          slug={slug}
          parent={folderId}
          folder={editingFolder.value ?? undefined}
          onClose={() => {
            editingFolder.value = undefined;
          }}
          onSaved={() => {
            editingFolder.value = undefined;
            void poll.refresh();
          }}
        />
      )}
      {moving.value && (
        <MoveSheet
          item={moving.value}
          folders={folders}
          spaces={[]}
          onClose={() => {
            moving.value = null;
          }}
          onSaved={() => {
            moving.value = null;
            void poll.refresh();
          }}
        />
      )}
      {sharing.value && params.project && (
        <ProjectShareSheet
          slug={params.project}
          onClose={() => {
            sharing.value = false;
          }}
          onChanged={poll.refresh}
        />
      )}
    </Shell>
  );
}

export function ProjectPage() {
  const { params } = useRoute();
  return (
    <SignedIn>
      <Project key={params.project} />
    </SignedIn>
  );
}
