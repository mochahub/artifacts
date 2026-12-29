import type { AddSource, SourceAdded } from "@artifacts/schema";
import { SOURCE_FILE_MAX, SOURCE_NOTE_MAX, SOURCE_TEXT_MAX } from "@artifacts/schema/constants";
import { api } from "../api.ts";

export type Draft = {
  kind: AddSource["kind"];
  url: string;
  text: string;
  file: File | null;
  title: string;
  note: string;
  outside: boolean;
};
export const EMPTY: Draft = {
  kind: "link",
  url: "",
  text: "",
  file: null,
  title: "",
  note: "",
  outside: false,
};
export const FILE_TYPES = [".txt", ".md", ".pdf", ".html"];

function webAddress(value: string) {
  try {
    const url = new URL(value.trim());
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** Why this can't be sent, in words, or null. The server checks again. */
export function problemWith(draft: Draft): string | null {
  if (draft.kind === "link") {
    const url = webAddress(draft.url);
    if (!url) return "Use a web address that starts with https:// or http://, without a password in it.";
    return url.length > 2000 ? "That address is too long." : null;
  }
  if (draft.kind === "text") {
    if (!draft.text.trim()) return "Paste or write some text first.";
    return new TextEncoder().encode(draft.text).length > SOURCE_TEXT_MAX ? "Text can be up to 1 MB." : null;
  }
  if (!draft.file?.size) return "Choose a file that isn't empty.";
  const name = draft.file.name.toLowerCase();
  if (!FILE_TYPES.some((type) => name.endsWith(type))) return "Choose a .txt, .md, .pdf or .html file.";
  // Text is read into the page itself, so it has the same limit as pasted text.
  if (/\.(txt|md)$/.test(name) && draft.file.size > SOURCE_TEXT_MAX) return "Text files can be up to 1 MB.";
  return draft.file.size > SOURCE_FILE_MAX ? "Files can be up to 10 MB." : null;
}

/** `id` is the client's: sending the same one again answers with what it made the first time. */
export function sourceForm(draft: Draft, id: string) {
  const source: AddSource = {
    id,
    kind: draft.kind,
    ...(draft.kind === "link" ? { url: draft.url.trim() } : { outside: draft.outside }),
    ...(draft.kind === "text" ? { text: draft.text } : {}),
    ...(draft.title.trim() ? { title: draft.title.trim() } : {}),
    ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
  };
  const form = new FormData();
  form.set("source", JSON.stringify(source));
  if (draft.kind === "file" && draft.file) form.set("file", draft.file, draft.file.name);
  return form;
}

export const addSource = (wiki: string, draft: Draft, id: string) =>
  api<SourceAdded>(`/api/wikis/${encodeURIComponent(wiki)}/sources`, {
    method: "POST",
    headers: { "X-Artifacts-Request": "1" },
    body: sourceForm(draft, id),
  });

/** What another app shared. Android puts a page's address in `text` as often as in `url`. */
export function sharedDraft(form: FormData): Draft {
  const exact = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };
  const read = (name: string) => exact(name).trim();
  const file = form.get("files");
  const text = read("text");
  const title = read("title").slice(0, 120);
  const url = read("url") || (webAddress(text) ? text : "");
  // It came from another app: outside until the person says otherwise.
  const draft = { ...EMPTY, title, outside: true };
  if (file instanceof File && file.size)
    return { ...draft, kind: "file", file, note: text.slice(0, SOURCE_NOTE_MAX) };
  if (url) return { ...draft, kind: "link", url, note: text === url ? "" : text.slice(0, SOURCE_NOTE_MAX) };
  // The text is evidence: its indentation and last line breaks stay as they came.
  return { ...draft, kind: "text", text: exact("text") };
}
