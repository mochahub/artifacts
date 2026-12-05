import { expect, test } from "bun:test";
import { linkCardInfo } from "./link-cards.ts";

test("summarizes filenames and sizes from the link without resolving the URL", () => {
  expect(
    linkCardInfo("https://cloud.example/remote.php/dav/Field%20notes.pdf?download=1", "Get it (24.8 MB)"),
  ).toEqual({ host: "cloud.example", file: "Field notes.pdf", size: "24.8 MB", drive: true });
  expect(linkCardInfo("https://cloud.example/index.php/s/abc", "Open")).toMatchObject({ drive: true });
  expect(linkCardInfo("https://cloud.example/s/abc", "Open")).toMatchObject({ drive: true });
  expect(linkCardInfo("https://example.com/archive", "There")).toMatchObject({ drive: false });
  expect(linkCardInfo("/same-page", "Internal")).toBeNull();
});
