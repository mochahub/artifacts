import type { Artifact } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import {
  Check,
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
import { DeliveryRows } from "./deliveries.tsx";
import { useDesktop } from "./desktop.ts";
import { DesktopMenu } from "./desktop-menu.tsx";
import { DetailsRows } from "./details.tsx";
import { ArchivedBanner, ArtifactMenu } from "./manage.tsx";
import type { PageTool } from "./more-button.tsx";
import { listsPages } from "./page-list.ts";
import { ShareSheet } from "./share.tsx";
import { Sheet } from "./sheet.tsx";
import { VersionSheet } from "./version-sheet.tsx";

type Open = "menu" | "share" | "decide" | "versions" | "more" | "details";

/** The artifact's actions and routing, and its pages when they can't link to each other. Opened from More. */
export function ArtifactSheet({
  anchor,
  artifact,
  current,
  version,
  onClose,
  onChanged,
  onComment,
  onComments,
  tools,
}: {
  anchor: HTMLButtonElement;
  artifact: Artifact;
  current: string;
  version: number;
  onClose(): void;
  /** `stay` keeps the version on screen: a decision is about that one and makes no other. */
  onChanged(options?: { stay?: boolean }): void;
  onComment?(): void;
  onComments?(): void;
  /** The page's own tools, listed first. */
  tools?: PageTool[];
}) {
  const desktop = useDesktop();
  const open = useSignal<Open>("menu");
  const item = desktop ? { role: "menuitem" as const, tabIndex: -1 } : undefined;
  const canDecide =
    artifact.permissions.comment && artifact.permissions.decide !== false && !artifact.archivedAt && me.value;
  const back = () => {
    open.value = "menu";
  };
  if (open.value === "share")
    return <ShareSheet artifact={artifact} onClose={back} onChanged={() => onChanged()} />;
  if (open.value === "decide")
    return (
      <DecideSheet
        artifact={artifact}
        version={version}
        onClose={back}
        onDone={() => onChanged({ stay: true })}
      />
    );
  if (open.value === "versions") return <VersionSheet artifact={artifact} onClose={back} />;
  if (open.value === "details")
    return (
      <Sheet title="Details" onClose={back}>
        <DetailsRows artifact={artifact} onChanged={() => onChanged()} />
      </Sheet>
    );
  if (open.value === "more")
    return (
      <ArtifactMenu
        artifact={artifact}
        onClose={back}
        onChanged={() => onChanged()}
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
  const content = (
    <>
      <ArchivedBanner menu={desktop} artifact={artifact} onChanged={() => onChanged()} />
      {listsPages(artifact.pages) &&
        [...groups.entries()].map(([group, pages]) => (
          <>
            {group && (
              <span class="gh split">
                <span>{group}</span>
                {!desktop && <span>{pages.length}</span>}
              </span>
            )}
            <div
              class="group"
              {...(desktop ? { role: "group" as const, "aria-label": group ?? "Pages" } : undefined)}
              key={group}
            >
              {pages.map((page, index) => (
                <a
                  class="li"
                  href={artifactHref(artifact, page.key)}
                  {...(desktop
                    ? { role: "menuitemradio" as const, tabIndex: -1, "aria-checked": page.key === current }
                    : undefined)}
                  aria-current={page.key === current ? "page" : undefined}
                  onClick={onClose}
                  key={page.key}
                >
                  {desktop && page.key === current ? (
                    <Check />
                  ) : group && !desktop ? (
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
      <DeliveryRows menu={desktop} artifact={artifact} />
      {artifact.decision && (
        <div class="status-note">
          <StatusWord card={artifact} />
          {artifact.decision.note && <p>{artifact.decision.note}</p>}
        </div>
      )}
      <div class="group" role={desktop ? "group" : undefined}>
        {artifact.permissions.guest && (
          <a
            class="li"
            {...item}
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
            {...(desktop && tool.pressed !== undefined
              ? { role: "menuitemcheckbox" as const, tabIndex: -1, "aria-checked": tool.pressed }
              : item)}
            aria-pressed={desktop ? undefined : tool.pressed}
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
          <button
            type="button"
            class="li btn-li"
            {...item}
            aria-keyshortcuts={desktop ? "c" : undefined}
            onClick={onComment}
          >
            <MessageCircle />
            <div class="grow">
              <div class="tt">Comment</div>
            </div>
            {desktop && (
              <span class="menu-kbd" aria-hidden="true">
                C
              </span>
            )}
          </button>
        )}
        {onComments && (
          <button type="button" class="li btn-li" {...item} onClick={onComments}>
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
            {...item}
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
            {...item}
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
          {...item}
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
          {...item}
          onClick={() => {
            open.value = "details";
          }}
        >
          <Info />
          <div class="grow">
            <div class="tt">Details</div>
          </div>
        </button>
        <a class="li" {...item} href={projectHref(artifact.project)} onClick={onClose}>
          <Folder />
          <div class="grow">
            <div class="tt">{artifact.projectName ?? artifact.project}</div>
          </div>
        </a>
        {artifact.permissions.manage && (
          <button
            type="button"
            class="li btn-li"
            {...item}
            data-destructive={desktop || undefined}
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
    </>
  );

  if (desktop) {
    return (
      <DesktopMenu anchor={anchor} title={artifact.title} version={version} onClose={onClose}>
        {content}
      </DesktopMenu>
    );
  }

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
      {content}
    </Sheet>
  );
}
