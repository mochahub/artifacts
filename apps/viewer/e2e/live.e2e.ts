import { expect, type FrameLocator, test } from "@playwright/test";
import { chooseMore, here, stranger, token } from "./helpers.ts";
import { publishFixture } from "./seed.ts";

test.describe.configure({ timeout: 120_000, mode: "serial" });
const slugFor = (project: string) => `poll-${project}`;

const live = (page: { frameLocator(selector: string): FrameLocator }) => page.frameLocator("iframe.live");

test("the poll works with no backend; shared counts add up and me stays personal", async ({
  page,
  browser,
}, info) => {
  const slug = slugFor(info.project.name);
  publishFixture("micro-app-poll", slug, token());
  await page.goto(`/demo/${slug}/poll`);
  const frame = live(page);
  // The buttons are in the HTML before app.js has wired them up; its first read means it has.
  await expect(page.getByText("Saved for")).toBeVisible();
  await frame.getByRole("button", { name: /^A/ }).click();
  await expect(frame.getByText("You picked A")).toBeVisible();
  await expect(frame.locator("#count-a")).toHaveText("1");
  // Told once, then out of the way of what the page keeps at its foot, though the page goes on reading.
  await expect(page.getByText("Saved for")).toBeHidden({ timeout: 15_000 });
  await expect(frame.getByText("You picked A")).toBeVisible();

  // A second person, by a comment link: their own `me`, the same `shared`.
  await page.goto(`/demo/${slug}`);
  await chooseMore(page, "Share");
  await page.getByRole("button", { name: "Change general access" }).click();
  await page.getByRole("button", { name: /^Anyone with the link/ }).click();
  const permission = page.getByRole("group", { name: "Link permission" });
  const canComment = permission.getByRole("button", { name: "Can comment" });
  await canComment.click();
  await expect(canComment).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Copy link" }).click();
  const url = (await page.getByTestId("share-url").textContent()) as string;
  const context = await stranger(browser);
  const guest = await context.newPage();
  await guest.goto(url);
  await expect(guest).toHaveURL(new RegExp(`/demo/${slug}/poll$`));
  const theirs = live(guest);
  await expect(theirs.getByText("Pick one")).toBeVisible();
  await expect(theirs.locator("#count-a")).toHaveText("1");
  await theirs.getByRole("button", { name: /^B/ }).click();
  await expect(theirs.getByText("You picked B")).toBeVisible();
  await expect(theirs.locator("#count-a")).toHaveText("1");
  await expect(theirs.locator("#count-b")).toHaveText("1");
  await context.close();

  await page.goto(`/demo/${slug}/poll`);
  await expect(live(page).getByText("You picked A")).toBeVisible();
  await expect(live(page).locator("#count-b")).toHaveText("1");
});

test("Try it swaps a frame for its live page, and Done puts the picture back", async ({ page }, info) => {
  const slug = slugFor(info.project.name);
  await page.goto(`/demo/${slug}/frames#frame=poll`);
  await expect(here(page, "Poll")).toBeVisible();
  await chooseMore(page, "Try it");
  const iframe = page.locator(".fr iframe.live");
  await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
  await expect(iframe).toHaveAttribute("allow", "fullscreen; local-network");
  await expect(iframe).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(live(page).getByRole("heading", { name: "Which direction?" })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(iframe).toHaveCount(0);
});

test("the bridge ignores other windows, and a frame can't name another artifact", async ({ page }, info) => {
  const slug = slugFor(info.project.name);
  await page.goto(`/demo/${slug}/poll`);
  await expect(live(page).getByRole("heading", { name: "Which direction?" })).toBeVisible();
  const answered = await page.evaluate(
    () =>
      new Promise<boolean>((done) => {
        const spy = document.createElement("iframe");
        spy.sandbox.add("allow-scripts");
        spy.srcdoc = `<script>addEventListener("message",(e)=>{if(e.data&&e.data.id==="spy")parent.postMessage("answered","*")});
          parent.postMessage({artifacts:1,id:"spy",op:{kind:"get",scope:"shared",key:"votes"}},"*")</script>`;
        addEventListener("message", (event) => {
          if (event.data === "answered") done(true);
        });
        document.body.append(spy);
        setTimeout(() => done(false), 800);
      }),
  );
  expect(answered).toBe(false);
});

test("a frame can't climb out of its data with a key", async ({ page }, info) => {
  const slug = slugFor(info.project.name);
  await page.goto(`/demo/${slug}/poll`);
  // The viewer fetches the artifact and a content token before the iframe starts loading.
  await expect(live(page).getByRole("heading", { name: "Which direction?" })).toBeVisible({
    timeout: 15_000,
  });
  const reached: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/(people|me)(\/|$|\?)/.test(new URL(request.url()).pathname)) reached.push(request.url());
  });
  const answer = await live(page)
    .locator("body")
    .evaluate(
      () =>
        new Promise((done) => {
          addEventListener("message", (event) => {
            if (event.data?.id === "climb") done(event.data);
          });
          parent.postMessage(
            { artifacts: 1, id: "climb", op: { kind: "get", scope: "shared", key: "../../../../people" } },
            "*",
          );
        }),
    );
  expect(answer).toMatchObject({ ok: false, error: { code: "invalid" } });
  expect(reached).toEqual([]);
});

test("the poll with a backend: votes stay hidden, totals come back", async ({ page }, info) => {
  const slug = `poll-b-${info.project.name}`;
  publishFixture("micro-app-poll-backend", slug, token());
  await page.goto(`/demo/${slug}/poll`);
  const frame = live(page);
  await frame.getByRole("button", { name: /^B/ }).click();
  await expect(frame.getByText("You picked B")).toBeVisible();
  await expect(frame.locator("#count-b")).toHaveText("1");
  await page.reload();
  await expect(live(page).getByText("You picked B")).toBeVisible();
});
