import type { ArtifactCard, ProjectRow } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import { ChevronRight, Folder as FolderIcon } from "lucide-preact";
import { artifactHref, projectHref } from "../paths.ts";
import { usePoll } from "../poll.ts";
import { type Folder, type SpaceContents, spaceApi } from "./library-folders.tsx";

export function SpaceTree({ project, path }: { project: ProjectRow; path: string }) {
  const href = projectHref(project.slug);
  const expanded = useSignal(false);
  const contents = usePoll<SpaceContents>(
    expanded.value ? `${spaceApi(project.slug)}/artifacts` : null,
    60_000,
  );
  return (
    <div>
      <div class="rail-branch">
        <button
          type="button"
          aria-label={`Expand ${project.name}`}
          aria-expanded={expanded.value}
          onClick={() => {
            expanded.value = !expanded.value;
          }}
        >
          <ChevronRight />
        </button>
        <a href={href} aria-current={path === href ? "page" : undefined}>
          {project.name}
        </a>
      </div>
      {expanded.value && (
        <div class="rail-children">
          {contents.error.value && <span class="ss">Couldn't load space.</span>}
          {contents.data.value && (
            <Branches
              project={href}
              path={path}
              parent={null}
              folders={contents.data.value.folders ?? []}
              items={contents.data.value.artifacts}
            />
          )}
        </div>
      )}
    </div>
  );
}

function Branches({
  project,
  path,
  parent,
  folders,
  items,
}: {
  project: string;
  path: string;
  parent: string | null;
  folders: Folder[];
  items: ArtifactCard[];
}) {
  return (
    <>
      {folders
        .filter(({ parentId }) => parentId === parent)
        .map((folder) => (
          <details key={folder.id}>
            <summary>
              <FolderIcon /> {folder.name}
            </summary>
            <div class="rail-children">
              <a href={`${project}?folder=${folder.id}`}>Open folder</a>
              <Branches project={project} path={path} parent={folder.id} folders={folders} items={items} />
            </div>
          </details>
        ))}
      {items
        .filter(({ folderId }) => (folderId ?? null) === parent)
        .map((item) => {
          const href = artifactHref(item);
          return (
            <a key={item.id} href={href} aria-current={path === href ? "page" : undefined}>
              {item.title}
            </a>
          );
        })}
    </>
  );
}
