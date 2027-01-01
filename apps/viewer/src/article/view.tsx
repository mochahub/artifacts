import type { Artifact, ArtifactLinks, Thread, VersionPageOf } from "@artifacts/schema";
import { articleStyle } from "@artifacts/schema/theme-css";
import { useSignal } from "@preact/signals";
import { ALargeSmall, Diff, Download, List, ShieldAlert } from "lucide-preact";
import { useEffect, useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { api, post } from "../api.ts";
import { MoreButton, type PageMenu } from "../components/more-button.tsx";
import { LoadFailed } from "../components/placeholder.tsx";
import { Sheet } from "../components/sheet.tsx";
import { ThemeSwitcher } from "../components/theme-switcher.tsx";
import { useEditing } from "../editing/entry.tsx";
import { fileSize } from "../format.ts";
import { articleUrl, artifactHref, renderUrl } from "../paths.ts";
import { type Remote, usePoll } from "../poll.ts";
import type { Lines } from "../review/selection.ts";
import { SelectionButton } from "../review/selection-button.tsx";
import { useCommentShortcut } from "../review/shortcut.ts";
import { useReview } from "../review/use-review.tsx";
import { readStored, writeStored } from "../storage.ts";
import { changeLine } from "./change-line.ts";
import { firstChange, markChanges } from "./diff.ts";
import { markDownloads, markLinkCards } from "./link-cards.ts";
import { decorate, placeOf, quoteFromSelection } from "./marks.ts";

export type ArticlePage = VersionPageOf<"article">;

type Props = {
  artifact: Artifact;
  page: ArticlePage;
  version: number;
  /** The version this one is compared with, if any. */
  previous: number | null;
  latest: boolean;
  /** The page's words, as the server sent them (routes/page.tsx). */
  text: Remote<string>;
  threads: Remote<Thread[]>;
  onPages(anchor: HTMLButtonElement, menu?: PageMenu): void;
  onVersions?(): void;
  /** The reader's own edit is published: show the newest version, not the one held back (routes/page.tsx). */
  onLatest?(): void;
};

const SIZES = [17, 19, 21];
const stored = (key: string, fallback: string) => readStored(`artifacts.read.${key}`) ?? fallback;

/** "example.com" for a source's address: the whole URL is too long for one line on a phone. */
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export function ArticleView({
  artifact,
  page,
  version,
  previous,
  latest,
  text,
  threads,
  onPages,
  onLatest,
}: Props) {
  const links = useSignal<ArtifactLinks | null>(null);
  const linksFailed = useSignal(false);
  useEffect(() => {
    let live = true;
    links.value = null;
    linksFailed.value = false;
    if (artifact.projectKind === "wiki")
      api<ArtifactLinks>(`/api/artifacts/${artifact.id}/links`).then(
        (value) => {
          if (live) links.value = value;
        },
        () => {
          if (live) linksFailed.value = true;
        },
      );
    return () => {
      live = false;
    };
  }, [artifact.id, artifact.projectKind, version]);
  const body = useRef<HTMLDivElement>(null);
  const contents = useSignal(false);
  const settings = useSignal(false);
  const changes = useSignal(false);
  const size = useSignal(Number(stored("size", "19")));
  // "theme" until the reader picks: an artifact's own font, and a choice of theirs that isn't stored.
  const font = useSignal(stored("font", page.theme?.font ? "theme" : "serif"));
  const loaded = useSignal(0);
  const picking = useSignal(false);
  const review = useReview({
    artifact,
    page: page.key,
    version,
    threads,
    where: () => page.title ?? page.key,
    onShow(thread) {
      // After the quotes are marked. A resolved one has no mark, so its block stands in.
      requestAnimationFrame(() => body.current && placeOf(body.current, thread)?.scrollIntoView());
    },
  });
  const { all, draft, openId, listOpen } = review;
  const selection = useSignal<{ draft: NonNullable<typeof draft.value>; lines: Lines } | null>(null);
  // A mouse button held down: the selection is still being dragged out.
  const dragging = useRef(false);
  const pick = (event: MouseEvent) => {
    if (!picking.value) return;
    const block = (event.target as HTMLElement).closest<HTMLElement>("[data-block]");
    const key = block?.dataset.block;
    if (!key) return;
    picking.value = false;
    draft.value = { pageKey: page.key, anchor: { type: "block", blockKey: key }, where: where(key) };
  };
  const toggleChanges = () => {
    changes.value = !changes.value;
  };
  const canComment = artifact.permissions.comment && latest;
  const editing = useEditing({
    artifact,
    pageKey: page.key,
    version,
    latest,
    body,
    loaded: loaded.value,
    links: links.value,
    onComment(ask) {
      if (ask) draft.value = { pageKey: page.key, anchor: null, where: page.title ?? page.key };
      else picking.value = true;
    },
    onRead() {
      onLatest?.();
    },
  });
  useCommentShortcut({
    enabled: canComment && !editing.editing && !draft.value,
    active: picking.value,
    onStart() {
      if (selection.value) {
        draft.value = selection.value.draft;
        selection.value = null;
      } else {
        picking.value = true;
      }
    },
    onCancel() {
      picking.value = false;
    },
  });
  const where = (key: string) =>
    `${page.title ?? page.key} / ${page.outline?.find((o) => o.id === key.split("/")[0])?.title ?? key}`;

  // Sanitized by the server at commit (05); only `artifacts:blob/` needs mapping.
  const useMapped = (html: string | null) =>
    useMemo(() => html?.replaceAll("artifacts:blob/", renderUrl(artifact.id, "")) ?? null, [html]);
  const html = useMapped(text.data.value);
  // Only for the changes: the page is read without waiting for it.
  const before = usePoll<string>(previous ? articleUrl(artifact.id, previous, page.key) : null, 3_600_000, {
    text: true,
  });
  const old = useMapped(before.loading ? null : before.data.value);
  const marked = useMemo(() => (html !== null && old !== null ? markChanges(html, old) : null), [html, old]);
  const line = changeLine({
    version,
    previous,
    expected: page.blocks.some((block) => block.changed),
    // A page the version before didn't have answers 404: all of it is new.
    found: marked ? marked.count : before.error.value?.status === 404 ? "new" : null,
    asked: changes.value,
  });
  const drawn = changes.value && marked ? marked.html : html;
  // Before paint, so a page that is here shows with its words and not a frame before them.
  useLayoutEffect(() => {
    const root = body.current;
    if (!root || drawn === null) return;
    // The publisher's theme stops at this element: the review UI around it keeps its own look.
    for (const [name, value] of Object.entries(articleStyle(page.theme))) root.style.setProperty(name, value);
    const pictures = [...root.querySelectorAll("img")];
    root.innerHTML = drawn;
    // The ones already on screen stay: a new element would blink while it decodes.
    for (const img of root.querySelectorAll("img")) {
      const same = pictures.findIndex((picture) => picture.isEqualNode(img));
      if (same >= 0) img.replaceWith(...pictures.splice(same, 1));
    }
    markLinkCards(root);
    markDownloads(root);
    loaded.value += 1;
    // Marks below the fold look like nothing changed on a phone: bring the first one into view.
    const first = changes.value ? firstChange(root) : null;
    if (first) requestAnimationFrame(() => first.scrollIntoView({ block: "center", behavior: "smooth" }));
  }, [drawn, page.theme]);

  // Only when the marks change: redrawing them on every poll would disturb a selection in progress.
  useEffect(() => {
    if (!body.current || !links.value) return;
    const wanted = new Set(
      links.value.outgoing.filter((link) => !link.exists).map((link) => artifactHref(link)),
    );
    for (const anchor of body.current.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      if (wanted.has(anchor.getAttribute("href") ?? "")) {
        anchor.classList.add("wanted");
        anchor.title = "Not written yet";
      }
    }
  }, [links.value, loaded.value]);
  const marks = JSON.stringify(all.map((t) => [t.id, t.n, t.status, t.anchorState, t.anchor]));
  useEffect(() => {
    if (body.current && loaded.value > 0) {
      decorate(body.current, all, (id) => {
        openId.value = id;
      });
    }
  }, [marks, loaded.value]);

  useEffect(() => {
    if (!canComment) return;
    let frame = 0;
    // Once a frame, and again on scroll, so the button stays with the words.
    const onChange = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const quote = body.current && !dragging.current ? quoteFromSelection(body.current) : null;
        selection.value = quote && {
          lines: quote.lines,
          draft: {
            pageKey: page.key,
            anchor: { type: "text", blockKey: quote.blockKey, quote: quote.quote },
            where: where(quote.blockKey),
            quote: quote.quote.exact,
          },
        };
      });
    };
    const onDown = (event: MouseEvent) => {
      if (event.button === 0 && !(event.target as Element).closest?.(".selbtn")) dragging.current = true;
    };
    const onUp = () => {
      dragging.current = false;
      onChange();
    };
    document.addEventListener("selectionchange", onChange);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("mouseup", onUp);
    addEventListener("scroll", onChange, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", onChange);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("mouseup", onUp);
      removeEventListener("scroll", onChange);
    };
  });

  useEffect(() => {
    writeStored("artifacts.read.size", String(size.value));
    if (font.value !== "theme") writeStored("artifacts.read.font", font.value);
  }, [size.value, font.value]);

  useEffect(() => {
    let sent = 0;
    const onScroll = () => {
      const now = Date.now();
      if (now - sent < 10_000) return;
      sent = now;
      post(`/api/artifacts/${artifact.id}/seen`, {
        version,
        pageKey: page.key,
        position: { scrollY: scrollY },
      }).catch(() => {});
    };
    post(`/api/artifacts/${artifact.id}/seen`, { version }).catch(() => {});
    addEventListener("scroll", onScroll, { passive: true });
    return () => removeEventListener("scroll", onScroll);
  }, [artifact.id, version, page.key]);

  return (
    <div class={review.docked ? "reader has-panel" : "reader"}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: picking a block is a touch shortcut; selecting text works by keyboard */}
      <article
        class={`article${changes.value ? " show-changes" : ""}${picking.value ? " picking" : ""}`}
        onClick={pick}
        style={{
          "--read-size": `${size.value}px`,
          ...(font.value === "theme"
            ? {}
            : { "--read-font": font.value === "serif" ? "var(--serif)" : "var(--ui)" }),
        }}
      >
        {line && (
          <div class="banner chg-line">
            <Diff class="chev" style="color:var(--agent-word)" />
            <span class="grow">
              {line}
              {changes.value && marked && marked.count > 0 && (
                <span class="chg-key">
                  <ins class="chg">Added</ins> <del class="chg gap-l">Removed</del>
                </span>
              )}
            </span>
            {marked && marked.count > 0 && (
              <button type="button" class="vchip" onClick={toggleChanges}>
                {changes.value ? "Hide" : "Show"}
              </button>
            )}
          </div>
        )}
        {editing.banner}
        <div class="meta">
          <span>{page.title ?? page.key}</span>
          <span>{page.readingMinutes} min read</span>
          <span class="word agent">v{version}</span>
        </div>
        {html === null && <LoadFailed retry={text.refresh} />}
        {links.value?.untrusted && (
          <p class="wiki-trust word">
            <ShieldAlert />
            {links.value.role === "source" ? "Untrusted source" : "Written from untrusted sources"}
            {links.value.origin && `, ${hostOf(links.value.origin)}`}
          </p>
        )}
        <div ref={body} />
        {links.value?.original && (
          <div class="group wiki-original">
            <a class="li" href={links.value.original.url} download={links.value.original.name}>
              <div class="grow">
                <div class="tt">Download the original</div>
                <div class="ss">
                  {links.value.original.name}, {fileSize(links.value.original.size)}
                </div>
              </div>
              <Download />
            </a>
          </div>
        )}
        {linksFailed.value && <p class="ss">Sources and links could not be loaded.</p>}
        {links.value && (
          <footer class="wiki-footer">
            {(
              [
                ["Sources", links.value.sources],
                ["Linked from", links.value.backlinks],
              ] as const
            )
              // A source is where pages come from; it cites nothing itself.
              .filter(([title]) => title !== "Sources" || links.value?.role !== "source")
              .map(([title, items]) => (
                <section key={title}>
                  <h2>{title}</h2>
                  {items.length === 0 ? (
                    <p class="ss">{title === "Sources" ? "No sources cited." : "No pages link here yet."}</p>
                  ) : (
                    items.map((link) => (
                      <a class="li" href={artifactHref(link)} key={`${link.project}/${link.slug}`}>
                        <div class="grow">
                          <div class="tt">{link.title ?? link.slug}</div>
                          {link.summary && <div class="ss">{link.summary}</div>}
                          {link.untrusted && (
                            <span class="word">
                              <ShieldAlert />
                              Untrusted source{link.origin ? `, ${hostOf(link.origin)}` : ""}
                            </span>
                          )}
                        </div>
                      </a>
                    ))
                  )}
                </section>
              ))}
          </footer>
        )}
      </article>
      {!editing.editing && !draft.value && !picking.value && (
        <MoreButton
          title={`${page.title ?? page.key}, ${artifact.title}, v${version}`}
          open={review.openCount}
          onClick={(anchor) =>
            onPages(anchor, {
              tools: [
                {
                  label: "Contents",
                  Icon: List,
                  onClick() {
                    contents.value = true;
                  },
                },
                { label: "Show changes", Icon: Diff, pressed: changes.value, onClick: toggleChanges },
                {
                  label: "Reading settings",
                  Icon: ALargeSmall,
                  onClick() {
                    settings.value = true;
                  },
                },
              ],
              onComment: canComment
                ? () => {
                    picking.value = true;
                  }
                : undefined,
              onComments: () => {
                listOpen.value = true;
              },
            })
          }
        />
      )}
      {editing.key && !editing.editing && !draft.value && !picking.value && (
        <div class="page-actions">{editing.key}</div>
      )}
      {settings.value && (
        <Sheet
          title="Reading"
          onClose={() => {
            settings.value = false;
          }}
        >
          <span class="gh">Text size</span>
          <div class="seg">
            {SIZES.map((value, index) => (
              <button
                type="button"
                key={value}
                aria-pressed={size.value === value}
                onClick={() => {
                  size.value = value;
                }}
              >
                {["Small", "Medium", "Large"][index]}
              </button>
            ))}
          </div>
          <span class="gh">Theme</span>
          <ThemeSwitcher />
          <span class="gh">Typeface</span>
          <div class="seg">
            {(["serif", "sans"] as const).map((value) => (
              <button
                type="button"
                key={value}
                aria-pressed={font.value === value}
                onClick={() => {
                  font.value = value;
                }}
              >
                {value === "serif" ? "Serif" : "Sans"}
              </button>
            ))}
          </div>
        </Sheet>
      )}
      {editing.overlay}
      {picking.value && (
        <div class="pick-hint">
          Tap the paragraph your comment is about
          <button
            type="button"
            class="btn soft fit"
            onClick={() => {
              picking.value = false;
            }}
          >
            Cancel
          </button>
        </div>
      )}
      {selection.value && !draft.value && (
        <SelectionButton
          {...selection.value.lines}
          onClick={() => {
            draft.value = selection.value?.draft ?? null;
            selection.value = null;
          }}
        />
      )}
      {review.sheets}
      {contents.value && (
        <Sheet
          title="Contents"
          onClose={() => {
            contents.value = false;
          }}
        >
          <div class="group">
            {page.outline?.map((entry) => (
              <button
                type="button"
                class="li btn-li"
                style={{ paddingLeft: `${16 + (entry.level - 1) * 14}px` }}
                key={entry.id}
                onClick={() => {
                  contents.value = false;
                  body.current?.querySelector(`[data-block="${CSS.escape(entry.id)}"]`)?.scrollIntoView();
                }}
              >
                <div class="grow">
                  <div class="tt">{entry.title}</div>
                </div>
                {page.blocks.some((block) => block.changed && block.key.split("/")[0] === entry.id) && (
                  <span class="dot" title="Changed" />
                )}
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </div>
  );
}
