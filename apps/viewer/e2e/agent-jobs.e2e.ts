import { readFileSync } from "node:fs";
import type { AgentJob, Connector, DocState, SourceAdded, WikiPage, WikiSpace } from "@artifacts/schema";
import { expect, type Page, type TestInfo, test } from "@playwright/test";
import { BoardFixture, checkout, firePointer, seedBoard } from "./boards-real.ts";
import { auth, box, overflowsSideways, watchErrors } from "./helpers.ts";
import { agentJob, connector, screens } from "./jobs-fixtures.ts";
import { BASE_URL } from "./stack.ts";

/** Agent jobs in the viewer (17). The pages, boards and runs are the server's; job states are put in its answers. */
test.use({ serviceWorkers: "block" });
// The editors ask for the page's state on a timer, so a request can be under way as a test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

const slugFor = (info: TestInfo, name: string) => `${name}-${info.project.name}-${info.repeatEachIndex}`;

async function seedWiki(page: Page, wiki: string, name = "Company brain") {
  const made = await page.request.post("/api/wikis", { headers: auth(), data: { slug: wiki, name } });
  expect(made.ok(), await made.text()).toBe(true);
}
/**
 * A page with nothing asked of an agent: a source added in the browser, its job cancelled. Publishing it
 * through the MCP would spend the 30 articles a minute that every spec's one token shares.
 */
async function addPage(page: Page, wiki: string, title: string) {
  const text = `# ${title}\n\nTeam is $12 a seat each month.`;
  const headers = { Origin: BASE_URL, "X-Artifacts-Request": "1" };
  const source = JSON.stringify({ id: crypto.randomUUID(), kind: "text", title, text });
  const made = await page.request.post(`/api/wikis/${wiki}/sources`, { headers, multipart: { source } });
  expect(made.status(), await made.text()).toBe(201);
  const { job, slug } = (await made.json()) as SourceAdded;
  const cancelled = await page.request.post(`/api/jobs/${job.id}/cancel`, { headers, data: {} });
  expect(cancelled.ok(), await cancelled.text()).toBe(true);
  return (await (await page.request.get(`/api/artifacts/by-slug/${wiki}/${slug}`)).json()).id as string;
}

/** The server's own page state, with this job in it. */
async function withJob(page: Page, id: string, job: () => AgentJob | null) {
  await page.route(`**/api/artifacts/${id}/doc`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as DocState), job: job() } });
  });
}
const withMachines = (page: Page, machines: () => Connector[]) =>
  page.route("**/api/connectors", (route) => route.fulfill({ json: machines() }));

const editor = (page: Page) => page.getByRole("textbox", { name: "Edit Pricing" });
async function openEditor(page: Page, wiki: string) {
  await page.goto(`/${wiki}/pricing/doc?edit=1`);
  await expect(editor(page)).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });
}
const startRun = async (page: Page, id: string) => {
  const response = await page.request.post(`/api/artifacts/${id}/doc/runs`, {
    headers: auth(),
    data: { goal: "Tidy the prices", agent: "Claude Code" },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).id as string;
};
const activeRuns = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/artifacts/${id}/doc`)).json()) as DocState).runs.filter(
    (run) => run.status === "active",
  ).length;

const banner = (page: Page) => page.locator(".job-line");
const STATES = [
  ["waiting", "Waiting for MacBook.", "Cancel"],
  ["starting", "Starting on MacBook.", "Cancel"],
  ["working", "Claude has the pen.", "Stop"],
  ["stopped", "Claude stopped before finishing.", "Try again"],
  ["failed", "T3 on this machine doesn't offer Claude Opus 5.6.", "Try again"],
] as const;

/** Every action is a thumb's width, inside the screen. */
async function thumbs(page: Page) {
  for (const target of await banner(page).locator("a, button").all()) {
    const size = await target.boundingBox();
    expect(size?.height).toBeGreaterThanOrEqual(44);
    expect((size?.x ?? 0) + (size?.width ?? 0)).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
  }
  expect(await overflowsSideways(page)).toBe(false);
}

test("a page's banner says where its job stands, and each action does what it says", async ({
  page,
}, info) => {
  const wiki = slugFor(info, "jobs-page");
  await seedWiki(page, wiki);
  const id = await addPage(page, wiki, "Pricing");
  let job: AgentJob | null = null;
  await withJob(page, id, () => job);
  const posted: { path: string; body: unknown }[] = [];
  await page.route(/\/api\/(jobs\/[^/]+\/cancel|artifacts\/[^/]+\/jobs)$/, (route) => {
    const path = new URL(route.request().url()).pathname;
    posted.push({ path, body: route.request().postDataJSON() });
    job = path.endsWith("cancel") ? null : agentJob("starting");
    return path.endsWith("cancel")
      ? route.fulfill({ json: { ok: true } })
      : route.fulfill({ status: 201, json: job });
  });
  for (const [state, text, action] of STATES) {
    job = agentJob(state);
    const { goal } = job;
    await openEditor(page, wiki);
    await expect(banner(page)).toContainText(text);
    await expect(banner(page)).toContainText(goal as string);
    await expect(banner(page).getByRole("link", { name: "Open in T3" })).toHaveCount(job.link ? 1 : 0);
    if (state !== "working") await expect(page.getByText("has the pen")).toHaveCount(0);
    await thumbs(page);
    await screens(page, info, `page-${state}`);
    await banner(page).getByRole("button", { name: action }).click();
    if (action === "Try again") {
      await expect(banner(page)).toContainText("Starting on MacBook.");
      expect(posted.pop()).toEqual({ path: `/api/artifacts/${id}/jobs`, body: { kind: "delegate", goal } });
    } else {
      await expect(banner(page)).toHaveCount(0);
      expect(posted.pop()?.path).toBe(`/api/jobs/${agentJob(state).id}/cancel`);
    }
  }
  // Someone else's: no machine's name, no session, and nothing about it that isn't theirs to see.
  job = agentJob("working", { mine: false, machine: null, link: null, by: "Ana" });
  await openEditor(page, wiki);
  await expect(banner(page)).toContainText("Claude has the pen. Typing takes it back.");
  await expect(banner(page).getByRole("link")).toHaveCount(0);
});

test("a board's banner says the same, from the page's state", async ({ page }, info) => {
  const relay = new BoardFixture(checkout());
  await seedBoard(page, { relay });
  let job: AgentJob | null = null;
  await withJob(page, relay.id, () => job);
  for (const [state, text, action] of STATES) {
    job = agentJob(state, { goal: "Turn this sketch into phone mocks" });
    await page.goto(relay.url);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page.locator(".bed .cv.board[data-ready='1']")).toBeVisible({ timeout: 15_000 });
    await expect(banner(page)).toContainText(text);
    if (state === "working") await expect(banner(page)).toContainText("Drawing takes it back.");
    await expect(banner(page).getByRole("button", { name: action })).toBeVisible();
    await thumbs(page);
    await screens(page, info, `board-${state}`);
  }
  job = null;
  await withMachines(page, () => [connector("MacBook")]);
  await page.goto(relay.url);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Delegate", exact: true }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("What should the agent do").fill("Turn this sketch into phone mocks");
  await expect(sheet).toContainText("Starts a T3 session on MacBook, with Opus 5.6 at low effort.");
  await expect(sheet.getByRole("button", { name: "Start" })).toBeEnabled();
  await screens(page, info, "board-delegate");
});

test("typing takes the pen back from a real run, and arriving changes don't", async ({ page }, info) => {
  const errors = watchErrors(page);
  const wiki = slugFor(info, "jobs-type");
  await seedWiki(page, wiki);
  const id = await addPage(page, wiki, "Pricing");
  await openEditor(page, wiki);
  await startRun(page, id);
  await expect(banner(page)).toContainText("Claude has the pen. Typing takes it back.");
  await screens(page, info, "page-own-run");
  // Opening, focusing and moving about are not typing.
  await editor(page).locator("p").last().click();
  await page.keyboard.press("ArrowLeft");
  expect(await activeRuns(page, id)).toBe(1);
  await page.keyboard.type("x");
  await expect(page.getByText("You have the pen. Write mode.")).toBeVisible();
  await expect.poll(() => activeRuns(page, id)).toBe(0);
  await expect(banner(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Write", exact: true }).first()).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(errors).toEqual([]);
});

async function draw(page: Page, info: TestInfo) {
  await page.getByRole("toolbar", { name: "Tools" }).getByRole("button", { name: /Pen/ }).first().click();
  const area = await box(page, ".bed .cv.board");
  const [x, y] = [area.x + area.w / 2, area.y + area.h / 2];
  const type = info.project.use.hasTouch ? "touch" : "mouse";
  await firePointer(page, "pointerdown", x, y, type, 1);
  for (let i = 1; i < 6; i++) await firePointer(page, "pointermove", x + i * 8, y + i * 3, type, 1);
  await firePointer(page, "pointerup", x + 48, y + 18, type, 1);
}

test("drawing takes the pen back from a real run", async ({ page }, info) => {
  const relay = new BoardFixture(checkout());
  await seedBoard(page, { relay });
  await page.goto(relay.url);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.locator(".bed .cv.board[data-ready='1']")).toBeVisible({ timeout: 15_000 });
  await startRun(page, relay.id);
  await expect(banner(page)).toContainText("Claude has the pen. Drawing takes it back.");
  await draw(page, info);
  await expect.poll(() => activeRuns(page, relay.id)).toBe(0);
  await expect(banner(page)).toHaveCount(0);
});

test("a board never says an agent has the pen before the page's state does", async ({ page }, info) => {
  const relay = new BoardFixture(checkout());
  await seedBoard(page, { relay });
  // The board already lists the run a machine opened when it took the job. The page's state is late.
  await startRun(page, relay.id);
  let answer: "wait" | "fail" | "starting" = "wait";
  const waiting: (() => void)[] = [];
  await page.route(`**/api/artifacts/${relay.id}/doc`, async (route) => {
    if (answer === "wait") await new Promise<void>((resolve) => waiting.push(resolve));
    if (answer !== "starting") return route.fulfill({ status: 503, json: {} });
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...(await response.json()), job: agentJob("starting") } });
  });
  const edit = async () => {
    const board = page.waitForResponse(`**/api/artifacts/${relay.id}/board`);
    await page.goto(relay.url);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page.locator(".bed .cv.board[data-ready='1']")).toBeVisible({ timeout: 15_000 });
    expect((await (await board).json()).runs[0].status).toBe("active");
  };
  await edit();
  await expect.poll(() => waiting.length).toBeGreaterThan(0);
  await expect(page.getByText("has the pen")).toHaveCount(0);
  answer = "starting";
  for (const go of waiting) go();
  await expect(banner(page)).toContainText("Starting on MacBook. Drawing cancels it.");
  await expect(page.getByText("has the pen")).toHaveCount(0);

  answer = "fail";
  const failed = page.waitForResponse(`**/api/artifacts/${relay.id}/doc`);
  await edit();
  await failed;
  await expect(page.getByText("has the pen")).toHaveCount(0);
  // Drawing still ends the run: that never waits for the banner.
  expect(await activeRuns(page, relay.id)).toBe(1);
  await draw(page, info);
  await expect.poll(() => activeRuns(page, relay.id)).toBe(0);
});

/** The on-screen keyboard as an iPhone reports it: visualViewport loses 336 pt (review.e2e.ts). */
const KEYBOARD = 336;
const raiseKeyboard = (page: Page) =>
  page.evaluate((keyboard) => {
    const viewport = window.visualViewport as VisualViewport;
    Object.defineProperty(viewport, "height", { configurable: true, get: () => innerHeight - keyboard });
    viewport.dispatchEvent(new Event("resize"));
  }, KEYBOARD);

test("with the keyboard up, both sheets sit on it and their button is in reach", async ({ page }, info) => {
  test.skip(info.project.name !== "iphone", "phone only");
  const wiki = slugFor(info, "jobs-keys");
  await seedWiki(page, wiki);
  await addPage(page, wiki, "Pricing");
  await withMachines(page, () => [connector("MacBook")]);
  const above = (page.viewportSize()?.height ?? 0) - KEYBOARD;
  const reach = async (name: string) => {
    const button = page.getByRole("dialog").getByRole("button", { name });
    await button.scrollIntoViewIfNeeded();
    const size = await button.boundingBox();
    expect(size?.height).toBeGreaterThanOrEqual(44);
    expect((size?.y ?? 0) + (size?.height ?? 0)).toBeLessThanOrEqual(above);
  };
  await openEditor(page, wiki);
  await page.getByRole("button", { name: "Delegate", exact: true }).first().click();
  await page.getByLabel("What should the agent do").fill("Cite the Q3 notes.");
  await raiseKeyboard(page);
  await reach("Start");
  await screens(page, info, "delegate-keyboard");
  await page.goto(`/${wiki}`);
  await page.getByRole("button", { name: "Add a source" }).click();
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await raiseKeyboard(page);
  await reach("Add source");
  await screens(page, info, "add-keyboard");
});

test("the Delegate sheet names the machine, and says what's missing", async ({ page }, info) => {
  const wiki = slugFor(info, "jobs-ask");
  await seedWiki(page, wiki);
  await addPage(page, wiki, "Pricing");
  let machines: Connector[] = [];
  await withMachines(page, () => machines);
  const sheet = page.getByRole("dialog");
  const ask = async () => {
    await openEditor(page, wiki);
    await page.getByRole("button", { name: "Delegate", exact: true }).first().click();
    await sheet.getByLabel("What should the agent do").fill("Cite the Q3 notes.");
  };
  const settings = sheet.getByRole("link", { name: "Open Settings › Agents" });
  const start = sheet.getByRole("button", { name: "Start" });

  machines = [connector("MacBook", { first: true }), connector("Desk")];
  await ask();
  await expect(sheet).toContainText(
    "Starts a T3 session on MacBook, with Opus 5.6 at low effort. You review what it changes. If agents there can't edit this page, it goes to another of your machines that can.",
  );
  await expect(start).toBeEnabled();
  await screens(page, info, "delegate-ready");
  // The server has no such machine: its own refusal is what people read, and then the way to fix it.
  await start.click();
  await expect(sheet.getByRole("alert")).toHaveText("Connect T3 on one of your machines first.");
  await expect(settings).toBeVisible();

  machines = [connector("MacBook", { online: false })];
  await ask();
  await expect(sheet).toContainText("MacBook is offline. It starts when it's back.");
  await expect(start).toBeEnabled();
  await screens(page, info, "delegate-offline");

  machines = [connector("MacBook", { runsJobs: false })];
  await ask();
  await expect(sheet).toContainText(
    "Update Artifacts on MacBook first: run artifacts upgrade there and restart the connector.",
  );
  await expect(start).toHaveCount(0);
  await screens(page, info, "delegate-old-connector");

  machines = [];
  await ask();
  await expect(sheet).toContainText("Connect T3 on one of your machines first.");
  await expect(start).toHaveCount(0);
  await screens(page, info, "delegate-no-machine");
  await settings.click();
  await expect(page).toHaveURL(/\/settings\/agents$/);
});

test("each source says where it stands, and can be filed or tried again", async ({ page }, info) => {
  const wiki = slugFor(info, "jobs-rows");
  await seedWiki(page, wiki);
  const source = (state: AgentJob["state"], over: Partial<AgentJob> = {}) =>
    agentJob(state, { kind: "source", goal: null, ...over });
  const rows: [slug: string, title: string, patch: Partial<WikiPage>, says: string, action: string | null][] =
    [
      ["waiting", "Supplier contract", { job: source("waiting") }, "Waiting for MacBook", null],
      ["starting", "Launch checklist", { job: source("starting") }, "Starting on MacBook", null],
      ["working", "Q3 board notes", { job: source("working") }, "Claude is filing it", null],
      ["done", "Pricing survey", { job: source("done"), citedBy: 3 }, "Done. Cited by 3 pages", null],
      [
        "stopped",
        "Support themes",
        { job: source("stopped") },
        "Claude stopped before finishing",
        "Try again",
      ],
      [
        "failed",
        "Competitor pricing",
        { job: source("failed") },
        "T3 on this machine doesn't offer Claude Opus 5.6.",
        "Try again",
      ],
      ["cited", "Team notes", { citedBy: 3 }, "Cited by 3 pages", null],
      ["hiring-plan", "Hiring plan", { citedBy: 0 }, "No page cites it yet", "File it"],
    ];
  const id = await addPage(page, wiki, "Hiring plan");
  const patches = new Map(rows.map(([slug, , patch]) => [slug, patch]));
  await page.route(`**/api/wikis/${wiki}`, async (route) => {
    const response = await route.fetch();
    const space = (await response.json()) as WikiSpace;
    // The one real source, once in each state.
    const [real] = space.sources;
    const sources = rows.map(([slug, title]) => ({ ...real, slug, title, job: null, ...patches.get(slug) }));
    await route.fulfill({ response, json: { ...space, sources } });
  });
  await page.goto(`/${wiki}`);
  for (const [, title, patch, says, action] of rows) {
    const row = page.locator(".source").filter({ has: page.getByText(title, { exact: true }) });
    await expect(row).toContainText(says);
    await expect(row.getByRole("button")).toHaveCount(action ? 1 : 0);
    await expect(row.getByRole("link", { name: `Open ${title} in T3` })).toHaveCount(patch.job?.link ? 1 : 0);
  }
  await page.getByRole("heading", { name: "Sources", exact: true }).scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const heading = [...document.querySelectorAll("h2")].find((h) => h.textContent === "Sources");
    scrollBy(0, (heading?.getBoundingClientRect().top ?? 0) - 24);
  });
  expect(await overflowsSideways(page)).toBe(false);
  await screens(page, info, "sources-top");
  const done = page.locator(".source").filter({ hasText: "Pricing survey" });
  await done.evaluate((row) => row.scrollIntoView({ block: "center" }));
  await screens(page, info, "sources-done");
  await page.getByRole("heading", { name: "Needs attention" }).scrollIntoViewIfNeeded();
  await screens(page, info, "sources-end");

  const asked: unknown[] = [];
  let refuse = true;
  await page.route(`**/api/artifacts/${id}/jobs`, (route) => {
    asked.push(route.request().postDataJSON());
    if (refuse)
      return route.fulfill({
        status: 409,
        json: { error: { code: "conflict", message: "You have 20 sources waiting already." } },
      });
    patches.set("hiring-plan", { job: source("starting"), citedBy: 0 });
    return route.fulfill({ status: 201, json: source("starting") });
  });
  const row = page.locator(".source").filter({ hasText: "Hiring plan" });
  await row.getByRole("button", { name: "File it: Hiring plan" }).click();
  await expect(row.getByRole("alert")).toHaveText("You have 20 sources waiting already.");
  refuse = false;
  await row.getByRole("button", { name: "File it: Hiring plan" }).click();
  await expect(row).toContainText("Starting on MacBook");
  await expect(row.getByRole("alert")).toHaveCount(0);
  expect(asked).toEqual([{ kind: "source" }, { kind: "source" }]);
});

/** What a multipart request's `source` field says, and whether a file came with it. */
function sent(body: Buffer | null) {
  const text = body?.toString("latin1") ?? "";
  const json = /name="source"\r\n\r\n([\s\S]*?)\r\n--/.exec(text)?.[1] ?? "{}";
  return { source: JSON.parse(json), file: /name="file"; filename="([^"]*)"/.exec(text)?.[1] ?? null };
}

test("Add a source: a link, text and a file, and a retry that adds nothing twice", async ({ page }, info) => {
  const wiki = slugFor(info, "jobs-add");
  await seedWiki(page, wiki);
  const got: ReturnType<typeof sent>[] = [];
  let fail = true;
  await page.route(`**/api/wikis/${wiki}/sources`, (route) => {
    const request = route.request();
    expect(request.headers()["x-artifacts-request"]).toBe("1");
    expect(request.headers()["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
    got.push(sent(request.postDataBuffer()));
    if (fail) return route.abort();
    const { id } = got.at(-1)?.source ?? {};
    const job = agentJob("waiting", { id, kind: "source", goal: null, machine: null });
    return route.fulfill({
      status: 201,
      json: { id, project: wiki, slug: "made", title: "Made", url: `/${wiki}/made`, job },
    });
  });
  await page.goto(`/${wiki}`);
  const open = page.getByRole("button", { name: "Add a source" });
  const sheet = page.getByRole("dialog", { name: "Add a source" });
  const add = sheet.getByRole("button", { name: "Add source" });

  await open.click();
  await expect(sheet.getByLabel("From outside your team")).toHaveCount(0);
  await screens(page, info, "add-link");
  await add.click();
  await expect(sheet.getByRole("alert")).toContainText("Use a web address");
  expect(got).toEqual([]);
  await sheet.getByLabel("Address").fill("https://example.com/report");
  await add.click();
  await expect(sheet.getByRole("alert")).toHaveText("Couldn't reach the server. Try again.");
  await screens(page, info, "add-failed");
  fail = false;
  await add.click();
  await expect(sheet).toHaveCount(0);
  expect(got).toHaveLength(2);
  expect(got[0]).toEqual(got[1]);
  expect(got[0]?.source).toMatchObject({ kind: "link", url: "https://example.com/report" });

  await open.click();
  await sheet.getByRole("button", { name: "Text", exact: true }).click();
  await sheet.getByLabel("Text", { exact: true }).fill("We agreed to raise Team to $14.");
  await sheet.getByLabel("Title (optional)").fill("Q3 board notes");
  await sheet.getByLabel("Note (optional)").fill("From the Tuesday call");
  await sheet.getByLabel("From outside your team").check();
  await screens(page, info, "add-text");
  // One hand on a phone: the way to finish is at the foot of the screen, not under it.
  await add.scrollIntoViewIfNeeded();
  await expect(add).toBeInViewport({ ratio: 1 });
  await add.click();
  await expect(sheet).toHaveCount(0);
  expect(got[2]?.source).toMatchObject({
    kind: "text",
    text: "We agreed to raise Team to $14.",
    title: "Q3 board notes",
    note: "From the Tuesday call",
    outside: true,
  });
  expect(got[2]?.source.id).not.toBe(got[1]?.source.id);

  await open.click();
  await sheet.getByRole("button", { name: "File", exact: true }).click();
  const picker = sheet.locator("input[type=file]");
  await expect(sheet).toContainText("PDF or HTML up to 10 MB, text or Markdown up to 1 MB.");
  await screens(page, info, "add-file-empty");
  await picker.setInputFiles({
    name: "NOTES.MD",
    mimeType: "text/markdown",
    buffer: Buffer.alloc(1024 * 1024 + 1, "a"),
  });
  await add.click();
  await expect(sheet.getByRole("alert")).toHaveText("Text files can be up to 1 MB.");
  await screens(page, info, "add-file-too-big");
  await picker.setInputFiles({
    name: "deck.pptx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("x"),
  });
  await add.click();
  await expect(sheet.getByRole("alert")).toHaveText("Choose a .txt, .md, .pdf or .html file.");
  await picker.setInputFiles({
    name: "survey.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.alloc(12_000, "a"),
  });
  await expect(sheet).toContainText("survey.pdf, 11.7 KB");
  await screens(page, info, "add-file");
  await add.click();
  await expect(sheet).toHaveCount(0);
  expect(got[3]).toMatchObject({ file: "survey.pdf", source: { kind: "file", outside: false } });
  expect(await overflowsSideways(page)).toBe(false);
});

test("sources on the real server: added, waiting for a machine, and their originals come back", async ({
  page,
}, info) => {
  const errors = watchErrors(page);
  const wiki = slugFor(info, "jobs-real");
  await seedWiki(page, wiki);
  await addPage(page, wiki, "Hiring plan");
  await page.goto(`/${wiki}`);
  const row = (title: string) =>
    page.locator(".source").filter({ has: page.getByText(title, { exact: true }) });
  // One an agent published, with no job yet: File it queues the real one.
  await expect(row("Hiring plan")).toContainText("No page cites it yet");
  await row("Hiring plan").getByRole("button", { name: "File it: Hiring plan" }).click();
  await expect(row("Hiring plan")).toContainText("Waiting for a machine");

  const sheet = page.getByRole("dialog", { name: "Add a source" });
  const open = async (kind: string) => {
    await page.getByRole("button", { name: "Add a source" }).click();
    await sheet.getByRole("button", { name: kind, exact: true }).click();
  };
  const add = async () => {
    const answer = page.waitForResponse(`**/api/wikis/${wiki}/sources`);
    await sheet.getByRole("button", { name: "Add source" }).click();
    const response = await answer;
    expect(response.status(), await response.text()).toBe(201);
    await expect(sheet).toHaveCount(0);
    return (await response.json()) as SourceAdded;
  };
  await open("Link");
  await sheet.getByLabel("Address").fill("https://example.com/report#part");
  const link = await add();
  expect(link.job).toMatchObject({ kind: "source", state: "waiting", machine: null, mine: true });
  await expect(row("example.com/report")).toContainText("Waiting for a machine");
  await expect(row("example.com/report")).toContainText("Untrusted");

  await open("Text");
  await sheet.getByLabel("Text", { exact: true }).fill("We agreed to raise Team to $14.");
  await sheet.getByLabel("Title (optional)").fill("Q3 board notes");
  await add();
  await expect(row("Q3 board notes")).toContainText("Waiting for a machine");
  await expect(row("Q3 board notes")).not.toContainText("Untrusted");

  await open("File");
  const bytes = Buffer.alloc(12_000, "%PDF-1.7 ");
  await sheet
    .locator("input[type=file]")
    .setInputFiles({ name: "survey.pdf", mimeType: "application/pdf", buffer: bytes });
  await sheet.getByLabel("From outside your team").check();
  const file = await add();
  await expect(row("survey.pdf")).toContainText("Untrusted");
  await screens(page, info, "sources-real");
  await page.goto(`/${wiki}/${file.slug}/doc`);
  await expect(page.locator(".article")).toContainText("survey.pdf (11.7 KB)");
  const original = page.getByRole("link", { name: /Download the original/ });
  await expect(original).toContainText("survey.pdf, 11.7 KB");
  await screens(page, info, "source-original");
  const download = page.waitForEvent("download");
  await original.click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe("survey.pdf");
  expect(readFileSync(await saved.path()).equals(bytes)).toBe(true);
  await expect(page).toHaveURL(new RegExp(`/${file.slug}/doc$`));
  expect(errors).toEqual([]);
});

test("a share from another app: pick the wiki, and old inbox links lead to the wiki", async ({
  page,
}, info) => {
  const wiki = slugFor(info, "jobs-share");
  await seedWiki(page, wiki, `Shared ${info.project.name}`);
  let form: unknown = null;
  await page.route(`**/api/wikis/${wiki}/sources`, (route) => {
    form = sent(route.request().postDataBuffer()).source;
    const job = agentJob("waiting", { kind: "source", goal: null });
    return route.fulfill({
      status: 201,
      json: { id: job.id, project: wiki, slug: "made", title: "Made", url: `/${wiki}/made`, job },
    });
  });
  // What public/sw.js hands over, once (src/sw.test.ts).
  await page.route("**/_shared-source/abc", (route) =>
    route.fulfill({
      contentType: "multipart/form-data; boundary=b",
      body: '--b\r\nContent-Disposition: form-data; name="title"\r\n\r\nA report\r\n--b\r\nContent-Disposition: form-data; name="text"\r\n\r\nhttps://example.com/report\r\n--b--\r\n',
    }),
  );
  await page.goto("/inbox/share?share=abc");
  await expect(page.getByLabel("Address")).toHaveValue("https://example.com/report");
  await expect(page.getByLabel("Title (optional)")).toHaveValue("A report");
  await expect(page).toHaveURL(/\/inbox\/share$/);
  await page.getByLabel("Wiki", { exact: true }).selectOption(wiki);
  expect(await overflowsSideways(page)).toBe(false);
  await screens(page, info, "share");
  await page.getByRole("button", { name: "Add source" }).click();
  await expect(page).toHaveURL(new RegExp(`/${wiki}$`));
  expect(form).toMatchObject({ kind: "link", url: "https://example.com/report", title: "A report" });

  await page.route("**/_shared-source/gone", (route) => route.fulfill({ status: 410 }));
  await page.goto("/inbox/share?share=gone");
  await expect(page.getByRole("alert")).toHaveText(
    "What you shared has expired. Share it again, or add it here.",
  );
  await page.goto(`/wikis/${wiki}/inbox`);
  await expect(page).toHaveURL(new RegExp(`/${wiki}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Shared ${info.project.name}`);
});

test("Settings › Agents: which machine is used first, and which must be updated", async ({ page }, info) => {
  let first = "connector-macbook";
  let several = true;
  await withMachines(page, () => [
    connector("MacBook", { first: first === "connector-macbook" }),
    ...(several
      ? [
          connector("Desk", { first: first === "connector-desk", platform: "linux" }),
          connector("Old laptop", { runsJobs: false, online: false }),
        ]
      : []),
  ]);
  const put: string[] = [];
  await page.route("**/api/connectors/*/first", (route) => {
    expect(route.request().method()).toBe("PUT");
    first = new URL(route.request().url()).pathname.split("/")[3] as string;
    put.push(first);
    return route.fulfill({ json: connector("Desk", { first: true }) });
  });
  await page.goto("/settings/agents");
  const machine = (name: string) => page.locator(".agent-branch").filter({ hasText: name });
  await expect(machine("MacBook")).toContainText("Used first for agent jobs");
  await expect(machine("Old laptop")).toContainText("Can't run agent jobs yet. Run artifacts upgrade there");
  // The choice is there without opening a machine's details, and only where there is one to make.
  await expect(page.getByRole("button", { name: /^Use .* first$/ })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Use Desk first" })).toBeVisible();
  await screens(page, info, "agents");
  await machine("Desk").locator("summary").click();
  await expect(page.getByRole("button", { name: "Revoke Desk" })).toBeVisible();
  await screens(page, info, "agents-open");
  await page.getByRole("button", { name: "Use Desk first" }).click();
  await expect(machine("Desk")).toContainText("Used first for agent jobs");
  await expect(machine("MacBook")).not.toContainText("Used first");
  expect(put).toEqual(["connector-desk"]);
  // With one machine there is nothing to choose.
  several = false;
  first = "connector-macbook";
  await page.reload();
  await expect(machine("MacBook")).toBeVisible();
  await expect(page.getByText("Used first for agent jobs")).toHaveCount(0);
});
