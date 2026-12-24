import { expect, type FrameLocator, type Page, test } from "@playwright/test";
import { token } from "./helpers.ts";
import { publishFixture } from "./seed.ts";

// Only a press follows a link (08). WebKit counts every look a test takes into a page as a press, and
// a trace looks all the time: with one running, the viewer would rightly follow the link this test
// says nobody pressed. So this test has a file of its own, and no trace.
test.use({ trace: "off" });
test.describe.configure({ timeout: 120_000 });
const live = (page: Page): FrameLocator => page.frameLocator("iframe.live");

test("a link a page sends by itself becomes a link to press, and no link reaches a screen that acts", async ({
  page,
}, info) => {
  const slug = `pushy-${info.project.name}`;
  publishFixture("linked-pages", slug, token());
  // What a hostile page would do: the fixture, opened at #pushy, sends a link on load with no click.
  // The test must not look into the page until that link has gone.
  const sent = page.waitForEvent("console", { predicate: (line) => line.text() === "pushy: sent" });
  await page.goto(`/demo/${slug}/film#pushy`);
  await sent;
  const offered = page.getByRole("link", { name: "Open How it was made" });
  await expect(offered).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/film#pushy$`));

  await offered.click();
  // The place the link named on the other page comes along.
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/making#method$`));
  await expect(live(page).getByRole("heading", { name: "How it was made" })).toBeVisible();
  await expect(live(page).getByText("Painted on glass")).toBeInViewport();

  // No link, pressed or not, leads to a screen that acts on arrival: these are dropped, and the
  // press behind them still goes where it says.
  await live(page)
    .locator("body")
    .evaluate(() => {
      for (const path of ["/s/some-share-token", "/api/auth/sign-out", "/settings/people"]) {
        parent.postMessage({ artifacts: 1, kind: "link", href: new URL(path, location.href).href }, "*");
      }
    });
  await live(page).getByRole("link", { name: "Back to the film" }).click();
  await expect(page).toHaveURL(new RegExp(`/demo/${slug}/film$`));
  await expect(live(page).getByRole("heading", { name: "The lighthouse film" })).toBeVisible();
});

test("a press on the viewer's own button doesn't open a link the page sends by itself", async ({
  page,
}, info) => {
  const slug = `quiet-${info.project.name}`;
  publishFixture("linked-pages", slug, token());
  await page.goto(`/demo/${slug}/film`);
  await expect(live(page).getByRole("heading", { name: "The lighthouse film" })).toBeVisible();
  let tabs = 0;
  page.on("popup", () => {
    tabs += 1;
  });
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.keyboard.press("Escape");
  await live(page)
    .locator("body")
    .evaluate(() =>
      parent.postMessage({ artifacts: 1, kind: "link", href: "http://outside.test/folder" }, "*"),
    );
  await expect(page.getByRole("link", { name: "Open outside.test" })).toBeVisible();
  expect(tabs).toBe(0);
});
