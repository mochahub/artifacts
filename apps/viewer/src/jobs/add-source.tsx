import "./jobs.css";
import type { ProjectRow, SourceAdded } from "@artifacts/schema";
import { SOURCE_NOTE_MAX } from "@artifacts/schema/constants";
import { useSignal } from "@preact/signals";
import { ChevronLeft } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { useLocation } from "preact-iso";
import { message } from "../api.ts";
import { SignedIn } from "../components/guard.tsx";
import { useKeyboardInset } from "../components/keyboard.ts";
import { Select } from "../components/select.tsx";
import { Sheet } from "../components/sheet.tsx";
import { Shell } from "../components/shell.tsx";
import { fileSize } from "../format.ts";
import { projectHref } from "../paths.ts";
import { usePoll } from "../poll.ts";
import { useTitle } from "../title.ts";
import { addSource, type Draft, EMPTY, FILE_TYPES, problemWith, sharedDraft } from "./source.ts";

const KINDS = [
  ["link", "Link"],
  ["text", "Text"],
  ["file", "File"],
] as const;

function SourceForm({
  wiki,
  initial = EMPTY,
  onAdded,
  children,
}: {
  wiki: string;
  initial?: Draft;
  onAdded(added: SourceAdded): void;
  /** The wiki picker, when the form isn't opened from one. */
  children?: ComponentChildren;
}) {
  const draft = useSignal(initial);
  const busy = useSignal(false);
  const error = useSignal<string | null>(null);
  const id = useRef(crypto.randomUUID());
  const picker = useRef<HTMLInputElement>(null);
  // The same thing sent again keeps its id, so a lost answer adds nothing twice. A changed one is new.
  useEffect(() => {
    id.current = crypto.randomUUID();
  }, [wiki]);
  const set = (change: Partial<Draft>) => {
    draft.value = { ...draft.value, ...change };
    id.current = crypto.randomUUID();
    error.value = null;
  };
  const { kind, url, text, file, title, note, outside } = draft.value;
  return (
    <form
      class="job-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (busy.value) return;
        error.value = wiki ? problemWith(draft.value) : "Choose a wiki first.";
        if (error.value) return;
        busy.value = true;
        addSource(wiki, draft.value, id.current).then(onAdded, (failure) => {
          busy.value = false;
          error.value = message(failure, "Couldn't reach the server. Try again.");
        });
      }}
    >
      {children}
      <fieldset class="seg theme-seg" aria-label="Kind of source" disabled={busy.value}>
        {KINDS.map(([value, word]) => (
          <button
            type="button"
            key={value}
            aria-pressed={kind === value}
            onClick={() => set({ kind: value })}
          >
            {word}
          </button>
        ))}
      </fieldset>
      {kind === "link" && (
        <label>
          Address
          <input
            class="field"
            type="url"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellcheck={false}
            placeholder="https://"
            maxLength={2000}
            disabled={busy.value}
            value={url}
            onInput={(event) => set({ url: event.currentTarget.value })}
          />
        </label>
      )}
      {kind === "text" && (
        <label>
          Text
          <textarea
            class="field"
            rows={4}
            disabled={busy.value}
            value={text}
            onInput={(event) => set({ text: event.currentTarget.value })}
          />
        </label>
      )}
      {kind === "file" && (
        <div class="job-file">
          <button
            type="button"
            class="btn soft fit"
            disabled={busy.value}
            onClick={() => picker.current?.click()}
          >
            {file ? "Change" : "Choose a file"}
          </button>
          <div class="grow ss">
            {file
              ? `${file.name}, ${fileSize(file.size)}`
              : "PDF or HTML up to 10 MB, text or Markdown up to 1 MB."}
          </div>
          <input
            ref={picker}
            type="file"
            hidden
            aria-label="File"
            accept={[...FILE_TYPES, "text/plain", "text/markdown", "text/html", "application/pdf"].join(",")}
            onChange={(event) => {
              const chosen = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (chosen) set({ file: chosen });
            }}
          />
        </div>
      )}
      <label>
        Title (optional)
        <input
          class="field"
          maxLength={120}
          disabled={busy.value}
          value={title}
          onInput={(event) => set({ title: event.currentTarget.value })}
        />
      </label>
      <label>
        Note (optional)
        <input
          class="field"
          maxLength={SOURCE_NOTE_MAX}
          disabled={busy.value}
          value={note}
          onInput={(event) => set({ note: event.currentTarget.value })}
        />
      </label>
      {kind !== "link" && (
        <label class="job-check">
          <input
            type="checkbox"
            disabled={busy.value}
            checked={outside}
            onChange={(event) => set({ outside: event.currentTarget.checked })}
          />
          From outside your team
        </label>
      )}
      {error.value && (
        <p class="err" role="alert">
          {error.value}
        </p>
      )}
      <button type="submit" class="btn mark" disabled={busy.value}>
        {busy.value ? "Adding…" : "Add source"}
      </button>
    </form>
  );
}

export function AddSourceSheet({
  wiki,
  onClose,
  onAdded,
}: {
  wiki: string;
  onClose(): void;
  onAdded(added: SourceAdded): void;
}) {
  useKeyboardInset();
  return (
    <Sheet title="Add a source" onClose={onClose}>
      <SourceForm wiki={wiki} onAdded={onAdded} />
    </Sheet>
  );
}

/** Where Android's share menu lands (public/sw.js): the same form, with the wiki to pick. */
export function ShareSource() {
  return (
    <SignedIn>
      <Shell>
        <Shared />
      </Shell>
    </SignedIn>
  );
}

function Shared() {
  const { route } = useLocation();
  const spaces = usePoll<ProjectRow[]>("/api/projects", 60_000);
  const shared = useSignal<Draft | null>(null);
  const expired = useSignal(false);
  const chosen = useSignal<string | null>(null);
  useTitle("Add a source");
  useEffect(() => {
    const id = new URLSearchParams(location.search).get("share");
    if (!id) {
      shared.value = EMPTY;
      return;
    }
    fetch(`/_shared-source/${encodeURIComponent(id)}`, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("expired");
        return response.formData();
      })
      .then(
        (form) => {
          shared.value = sharedDraft(form);
        },
        () => {
          expired.value = true;
          shared.value = EMPTY;
        },
      );
    // What was shared is read once and held only by this page, so its key means nothing afterwards.
    history.replaceState(null, "", location.pathname);
  }, []);
  const wikis = (spaces.data.value ?? []).filter((space) => space.kind === "wiki");
  const wiki = chosen.value ?? (wikis.length === 1 ? wikis[0]?.slug : "") ?? "";
  return (
    <>
      <a class="back" href="/projects">
        <ChevronLeft />
        Library
      </a>
      <h1 class="h1">Add a source</h1>
      {expired.value && (
        <p class="err" role="alert">
          What you shared has expired. Share it again, or add it here.
        </p>
      )}
      {shared.value && (
        <SourceForm
          wiki={wiki}
          initial={shared.value}
          onAdded={(added) => route(projectHref(added.project), true)}
        >
          <div class="job-pick">
            <label for="source-wiki">Wiki</label>
            <Select
              id="source-wiki"
              class="field"
              value={wiki}
              onChange={(event) => {
                chosen.value = event.currentTarget.value;
              }}
            >
              <option value="">
                {spaces.loading ? "Loading wikis…" : wikis.length ? "Choose a wiki" : "No wikis yet"}
              </option>
              {wikis.map((space) => (
                <option key={space.id} value={space.slug}>
                  {space.name}
                </option>
              ))}
            </Select>
          </div>
        </SourceForm>
      )}
    </>
  );
}
