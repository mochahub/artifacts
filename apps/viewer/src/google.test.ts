import { describe, expect, test } from "bun:test";
import { googleAnswer } from "./google.ts";

describe("what a way back from Google says", () => {
  test("an answer that means nothing in a place shows nothing there", () => {
    expect(googleAnswer("sign-in", "linked")).toBeNull();
    expect(googleAnswer("reauth", "tested")).toBeNull();
  });

  test.each([null, undefined, "", "nonsense", "constructor", "__proto__"])("%p shows nothing", (outcome) => {
    expect(googleAnswer("sign-in", outcome)).toBeNull();
  });
});
