import { describe, expect, test } from "bun:test";
import type { AgentJob, Connector, Run } from "@artifacts/schema";
import { SOURCE_FILE_MAX, SOURCE_TEXT_MAX } from "@artifacts/schema/constants";
import { fileSize } from "../format.ts";
import { bannerOf, placeFor, standingOf } from "./copy.ts";
import { EMPTY, problemWith, sharedDraft, sourceForm } from "./source.ts";

const job = (state: AgentJob["state"], over: Partial<AgentJob> = {}): AgentJob => ({
  id: "job-1",
  kind: "delegate",
  state,
  machine: "MacBook",
  link: null,
  goal: "Cite the notes",
  run: null,
  by: "Zahin",
  mine: true,
  at: "2026-01-01T00:00:00Z",
  error: null,
  ...over,
});
const run = { id: "run-1", status: "active", goal: "Tidy up", agent: "Codex" } as Run;
const banner = (value: AgentJob | null, active: Run | null = null) =>
  bannerOf(value, active, "Typing", false);
const machine = (label: string, over: Partial<Connector> = {}) =>
  ({ id: label, label, online: true, runsJobs: true, ...over }) as Connector;

describe("the page's banner", () => {
  test("nothing to say", () => {
    expect(banner(null)).toBeNull();
    expect(banner(job("done"))).toBeNull();
  });
  test("says the pen is held only once a session works", () => {
    expect(banner(job("waiting"))).toMatchObject({ text: "Waiting for MacBook.", action: "cancel" });
    expect(banner(job("starting"))).toMatchObject({ text: "Starting on MacBook.", action: "cancel" });
    // Its run opens at the claim, before the session: typing ends it, and the banner says so.
    expect(banner(job("starting"), run)?.text).toBe("Starting on MacBook. Typing cancels it.");
    expect(banner(job("working", { link: "https://t3.example.test/1" }), run)).toMatchObject({
      text: "Claude has the pen. Typing takes it back.",
      link: "https://t3.example.test/1",
      action: "stop",
    });
  });
  test("a run an agent started by itself", () => {
    expect(banner(null, run)).toMatchObject({
      text: "Codex has the pen. Typing takes it back.",
      goal: "Tidy up",
    });
    expect(banner(job("stopped"), run)?.text).toStartWith("Codex has the pen");
  });
  test("over without finishing", () => {
    expect(banner(job("stopped"))).toMatchObject({
      text: "Claude stopped before finishing.",
      action: "retry",
    });
    expect(banner(job("failed", { error: "T3 said no." }))?.text).toBe("T3 said no.");
    expect(banner(job("failed"))?.text).toBe("Claude couldn't start.");
  });
  test("someone else's job: no machine name, and only an approver can end it", () => {
    const theirs = job("waiting", { mine: false, machine: null });
    expect(banner(theirs)).toMatchObject({ text: "Waiting for a machine.", action: null });
    expect(bannerOf(theirs, null, "Drawing", true)?.action).toBe("cancel");
  });
});

describe("a source's row", () => {
  test.each([
    [{ job: job("waiting", { machine: null }), citedBy: 0 }, "Waiting for a machine", null],
    [{ job: job("starting"), citedBy: 0 }, "Starting on MacBook", null],
    [{ job: job("working"), citedBy: 2 }, "Claude is filing it", null],
    [{ job: job("done"), citedBy: 3 }, "Done. Cited by 3 pages", null],
    [{ job: job("stopped"), citedBy: 1 }, "Claude stopped before finishing", "Try again"],
    [{ job: job("failed", { error: "No T3." }), citedBy: 0 }, "No T3.", "Try again"],
    [{ job: null, citedBy: 1 }, "Cited by 1 page", null],
    [{ job: null, citedBy: 0 }, "No page cites it yet", "File it"],
  ] as const)("%#: %s", (page, text, action) => {
    expect(standingOf(page)).toMatchObject({ text, action });
  });
  test("an older server says nothing", () => expect(standingOf({})).toBeNull());
});

describe("where a Delegate job runs", () => {
  const starts = "Starts a T3 session on MacBook, with Opus 5.6 at low effort. You review what it changes.";
  test("the machine used first, if it's online", () => {
    // The list is already in the server's order. More than one, and which can edit the page is its to say.
    const other = " If agents there can't edit this page, it goes to another of your machines that can.";
    expect(placeFor([machine("MacBook", { first: true }), machine("Desk")])).toEqual({
      start: true,
      text: `${starts}${other}`,
    });
    expect(placeFor([machine("Old", { runsJobs: false }), machine("MacBook")]).text).toBe(starts);
    expect(placeFor([machine("Desk", { first: true, online: false }), machine("MacBook")]).text).toBe(
      `${starts}${other}`,
    );
  });
  test("offline", () =>
    expect(placeFor([machine("MacBook", { online: false })])).toEqual({
      start: true,
      text: `${starts} MacBook is offline. It starts when it's back.`,
    }));
  test("none, and only old ones", () => {
    expect(placeFor([])).toEqual({ start: false, text: "Connect T3 on one of your machines first." });
    expect(placeFor([machine("MacBook", { runsJobs: false })])).toEqual({
      start: false,
      text: "Update Artifacts on MacBook first: run artifacts upgrade there and restart the connector.",
    });
  });
  test("the list didn't load", () => expect(placeFor(null).start).toBe(true));
});

describe("adding a source", () => {
  const read = (form: FormData) => JSON.parse(String(form.get("source")));
  test("a link never carries `outside`, and empty fields stay out", () => {
    const form = sourceForm({ ...EMPTY, url: " https://example.com/a ", title: " " }, "id-1");
    expect(read(form)).toEqual({ id: "id-1", kind: "link", url: "https://example.com/a" });
    expect(form.has("file")).toBe(false);
  });
  test("text and a file", () => {
    const text = { ...EMPTY, kind: "text" as const, text: "Notes", note: "From Ana", outside: true };
    expect(read(sourceForm(text, "id-2"))).toEqual({
      id: "id-2",
      kind: "text",
      text: "Notes",
      note: "From Ana",
      outside: true,
    });
    const file = new File(["a"], "a.md");
    const form = sourceForm({ ...EMPTY, kind: "file", file, text: "left over" }, "id-3");
    expect(read(form)).toEqual({ id: "id-3", kind: "file", outside: false });
    expect((form.get("file") as File).name).toBe("a.md");
  });
  test("what can't be sent", () => {
    for (const url of ["", "example.com", "javascript:alert(1)", "https://a:b@example.com"])
      expect(problemWith({ ...EMPTY, url })).toContain("web address");
    expect(problemWith({ ...EMPTY, url: "http://example.com" })).toBeNull();
    const file = (name: string, size: number) =>
      problemWith({ ...EMPTY, kind: "file", file: { name, size } as File });
    expect(file("A.PDF", 10)).toBeNull();
    expect(file("a.docx", 10)).toContain(".pdf");
    expect(file("a.pdf", SOURCE_FILE_MAX + 1)).toContain("10 MB");
    expect(file("a.pdf", SOURCE_TEXT_MAX + 1)).toBeNull();
    // The limit goes by the extension, however it's typed.
    for (const name of ["a.md", "a.txt", "Notes.MD", "Notes.Txt"]) {
      expect(file(name, SOURCE_TEXT_MAX)).toBeNull();
      expect(file(name, SOURCE_TEXT_MAX + 1)).toBe("Text files can be up to 1 MB.");
    }
    for (const name of ["a.html", "Survey.Pdf"]) {
      expect(file(name, SOURCE_FILE_MAX)).toBeNull();
      expect(file(name, SOURCE_FILE_MAX + 1)).toBe("Files can be up to 10 MB.");
    }
    expect(problemWith({ ...EMPTY, kind: "text", text: " " })).toContain("text");
  });
  test("what another app shares", () => {
    const share = (values: Record<string, string | File>) => {
      const form = new FormData();
      for (const [name, value] of Object.entries(values)) form.set(name, value);
      return sharedDraft(form);
    };
    expect(share({ text: "https://example.com/a", title: "A" })).toMatchObject({
      kind: "link",
      url: "https://example.com/a",
      note: "",
      title: "A",
    });
    expect(share({ text: "Worth reading", url: "https://example.com" })).toMatchObject({
      note: "Worth reading",
    });
    // Exactly as it came, line breaks and indentation included.
    const code = "\n    indented\r\n\ttabbed\n\n";
    expect(share({ text: code })).toMatchObject({ kind: "text", text: code });
    expect(JSON.parse(String(sourceForm(share({ text: code }), "id-4").get("source"))).text).toBe(code);
    expect(share({ text: "  https://example.com/a\n" })).toMatchObject({
      kind: "link",
      url: "https://example.com/a",
      note: "",
    });
    expect(share({ text: "Two words" })).toMatchObject({ kind: "text", text: "Two words", outside: true });
    expect(share({ files: new File(["a"], "a.txt") })).toMatchObject({ kind: "file", outside: true });
  });
  test("sizes", () => {
    expect([840, 1024, 12_000, 3_400_000].map(fileSize)).toEqual(["840 B", "1 KB", "11.7 KB", "3.2 MB"]);
  });
});
