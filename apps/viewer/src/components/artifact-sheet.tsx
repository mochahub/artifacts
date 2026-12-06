import type { Artifact } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import {
  Ellipsis,
  FileText,
  Folder,
  History,
  Images,
  Info,
  MessageCircle,
  Scale,
  Share,
  User,
} from "lucide-preact";
import { artifactHref, projectHref } from "../paths.ts";
import { DecideSheet } from "../review/sheets.tsx";
import { me } from "../session.ts";
import { StatusWord } from "./cards.tsx";
import type { PageTool } from "./corner.tsx";
import { DeliveryRows } from "./deliveries.tsx";
import { DetailsRows } from "./details.tsx";
import { ArchivedBanner, ArtifactMenu } from "./manage.tsx";
import { ShareSheet } from "./share.tsx";
import { Sheet } from "./sheet.tsx";
import { VersionSheet } from "./version-sheet.tsx";

type Open = "menu" | "share" | "decide" | "versions" | "more" | "details";

/**
 * Everything around an artifact, in one sheet opened from its page: the other pages, share, decide,
 * versions and the project. An artifact opens straight onto its work, so this replaces the overview screen.
 */
export function ArtifactSheet({
  artifact,
  current,
  version,
  onClose,
  onChanged,
  onComment,
  onComments,
  tools,
}: {
  artifact: Artifact;
  current: string;
  version: number;
  onClose(): void;
  onChanged(): void;
  onComment?(): void;
  onComments?(): void;
  /** The page's own tools, listed first. */
  tools?: PageTool[];
}) {
  const open = useSignal<Open>("menu");
  const canDecide =
    artifact.permissions.comment && artifact.permissions.decide !== false && !artifact.archivedAt && me.value;
  const back = () => {
    open.value = "menu";
  };
  if (open.value === "share") return <ShareSheet artifact={artifact} onClose={back} onChanged={onChanged} />;
  if (open.value === "decide") return <DecideSheet artifact={artifact} onClose={back} onDone={onChanged} />;
  if (open.value === "versions") return <VersionSheet artifact={artifact} onClose={back} />;
  if (open.value === "details")
    return (
      <Sheet title="Details" onClose={back}>
        <DetailsRows artifact={artifact} onChanged={onChanged} />
      </Sheet>
    );
  if (open.value === "more")
    return (
      <ArtifactMenu
        artifact={artifact}
        onClose={back}
        onChanged={onChanged}
        onShare={() => {
          open.value = "share";
        }}
        onHistory={() => {
          open.value = "versions";
        }}
      />
    );

  const groups = new Map<string | null, Artifact["pages"]>();
  for (const page of artifact.pages) groups.set(page.group, [...(groups.get(page.group) ?? []), page]);
  return (
    <Sheet
      title={artifact.title}
      className="artifact-sheet"
      onClose={onClose}
      extra={
        <button
          type="button"
          class="vchip"
          aria-label={`Version history, viewing v${version}`}
          onClick={() => {
            open.value = "versions";
          }}
        >
          v{version}
        </button>
      }
    >
      <ArchivedBanner artifact={artifact} onChanged={onChanged} />
      {artifact.pages.length > 1 &&
        [...groups.entries()].map(([group, pages]) => (
          <>
            {group && (
              <span class="gh split">
                <span>{group}</span>
                <span>{pages.length}</span>
              </span>
            )}
            <div class="group" key={group}>
              {pages.map((page, index) => (
                <a
                  class="li"
                  href={artifactHref(artifact, page.key)}
                  aria-current={page.key === current ? "page" : undefined}
                  onClick={onClose}
                  key={page.key}
                >
                  {group ? (
                    <span class="fn num">{String(index + 1).padStart(2, "0")}</span>
                  ) : (
                    <span class="kind">{page.kind === "article" ? <FileText /> : <Images />}</span>
                  )}
                  <div class="grow">
                    <div class="tt">{page.title ?? page.key}</div>
                  </div>
                  {page.changed && <span class="dot" title="Changed" />}
                  {page.open > 0 && <b class="count">{page.open}</b>}
                </a>
              ))}
            </div>
          </>
        ))}
      <DeliveryRows artifact={artifact} />
      {artifact.decision && (
        <div class="status-note">
          <StatusWord card={artifact} />
          {artifact.decision.note && <p>{artifact.decision.note}</p>}
        </div>
      )}
      <div class="group">
        {artifact.permissions.guest && (
          <a
            class="li"
            href={`/settings/profile?next=${encodeURIComponent(artifactHref(artifact, current))}`}
          >
            <User />
            <span class="grow tt">Your profile</span>
          </a>
        )}
        {tools?.map((tool) => (
          <button
            type="button"
            class="li btn-li"
            key={tool.label}
            aria-pressed={tool.pressed}
            onClick={() => {
              onClose();
              tool.onClick();
            }}
          >
            <tool.Icon />
            <div class="grow">
              <div class="tt">{tool.label}</div>
            </div>
            {tool.pressed && (
              <span class="ss" aria-hidden="true">
                On
              </span>
            )}
            {!!tool.count && <span class="ss">{tool.count}</span>}
          </button>
        ))}
        {onComment && (
          <button type="button" class="li btn-li" onClick={onComment}>
            <MessageCircle />
            <div class="grow">
              <div class="tt">Comment</div>
            </div>
          </button>
        )}
        {onComments && (
          <button type="button" class="li btn-li" onClick={onComments}>
            <MessageCircle />
            <div class="grow">
              <div class="tt">View comments</div>
            </div>
          </button>
        )}
        {artifact.permissions.share && !artifact.archivedAt && (
          <button
            type="button"
            class="li btn-li"
            onClick={() => {
              open.value = "share";
            }}
          >
            <Share />
            <div class="grow">
              <div class="tt">Share</div>
            </div>
          </button>
        )}
        {canDecide && (
          <button
            type="button"
            class="li btn-li"
            onClick={() => {
              open.value = "decide";
            }}
          >
            <Scale />
            <div class="grow">
              <div class="tt">Approve or request changes</div>
            </div>
          </button>
        )}
        <button
          type="button"
          class="li btn-li"
          onClick={() => {
            open.value = "versions";
          }}
        >
          <History />
          <div class="grow">
            <div class="tt">Version history</div>
          </div>
        </button>
        <button
          type="button"
          class="li btn-li"
          onClick={() => {
            open.value = "details";
          }}
        >
          <Info />
          <div class="grow">
            <div class="tt">Details</div>
          </div>
        </button>
        <a class="li" href={projectHref(artifact.project)} onClick={onClose}>
          <Folder />
          <div class="grow">
            <div class="tt">{artifact.projectName ?? artifact.project}</div>
          </div>
        </a>
        {artifact.permissions.manage && (
          <button
            type="button"
            class="li btn-li"
            onClick={() => {
              open.value = "more";
            }}
          >
            <Ellipsis />
            <div class="grow">
              <div class="tt">Archive or delete</div>
            </div>
          </button>
        )}
      </div>
    </Sheet>
  );
}
