import { describe, expect, test } from "bun:test";
import rehypeParse from "rehype-parse";
import rehypeStringify from "rehype-stringify";
import { unified } from "unified";
import { sanitizeArticle } from "./sanitize.ts";

describe("article images", () => {
  test.each([
    ["a protocol-relative address", '<img src="//evil.test/pixel.png">'],
    ["a path on the viewer's own origin", '<img src="/api/me">'],
    ["a relative path", '<img src="pictures/a.png">'],
    ["an absolute address", '<img src="https://evil.test/pixel.png">'],
    ["a data URL", '<img src="data:image/svg+xml,<svg/>">'],
    ["a blob path that climbs out", '<img src="artifacts:blob/../../me">'],
    ["a blob path with a query", '<img src="artifacts:blob/abc?x=/api/me">'],
  ])("drops %s", (_, html) => {
    expect(sanitizeArticle(html)).toBe("<img>");
  });

  test("keeps a bundle image", () => {
    const hash = "a".repeat(64);
    expect(sanitizeArticle(`<img src="artifacts:blob/${hash}" alt="x">`)).toBe(
      `<img src="artifacts:blob/${hash}" alt="x">`,
    );
  });
});

describe("svg paint", () => {
  const fill = (value: string) => sanitizeArticle(`<svg><path d="M0 0" fill='${value}'/></svg>`);

  test.each([
    "url(//evil.test/x.svg#a)",
    "url(https://evil.test/x.svg#a)",
    "url(x.svg#a)",
    "u\\72l(//evil.test/x.svg#a)",
    "red url(//evil.test/x.svg#a)",
  ])("drops the fill %p", (value) => {
    expect(fill(value)).toBe('<svg><path d="M0 0"></path></svg>');
  });

  test.each([
    "none",
    "#fff",
    "#5e6470",
    "currentColor",
    "rgb(236, 236, 255)",
    "rgba(0, 0, 0, 0.5)",
    "hsl(210 20% 40% / 50%)",
    "url(#grad)",
    'url("#grad")',
  ])("keeps the fill %p", (value) => {
    expect(fill(value)).toContain("fill=");
  });

  test("keeps internal marker references, not external ones", () => {
    const clean = sanitizeArticle(
      '<svg><path d="M0 0" marker-end="url(#arrow)"/><path d="M0 0" marker-end="url(https://evil.test/#a)"/></svg>',
    );
    expect(clean).toContain('marker-end="url(#arrow)"');
    expect(clean).not.toContain("evil.test");
  });

  test("applies to stroke too", () => {
    expect(sanitizeArticle('<svg><path stroke="url(//evil.test/x.svg#a)"/></svg>')).not.toContain("stroke");
  });

  test("a quoted internal reference survives a second pass", () => {
    const once = fill('url("#grad")');
    expect(sanitizeArticle(once)).toBe(once);
  });
});

describe("hostile markup", () => {
  test("drops script and style, and keeps the block keys", () => {
    const clean = sanitizeArticle(
      '<p data-block="a">Hi<script>alert(1)</script></p><style>body{display:none}</style>',
    );
    expect(clean).toBe('<p data-block="a">Hi</p>');
  });

  test("is stable: sanitizing twice changes nothing", () => {
    const once = sanitizeArticle(
      '<h2 id="a" data-block="a">T</h2><table><tr><td align="left">x</td></tr></table>',
    );
    expect(sanitizeArticle(once)).toBe(once);
  });

  test.each([
    '<a href="java&#9;script:alert(1)">x</a>',
    '<a href=" javascript:alert(1)">x</a>',
    '<a href="&#106;avascript&colon;alert(1)">x</a>',
    '<a href="data:text/html,x">x</a>',
    '<svg><a href="javascript:alert(1)"><text>x</text></a></svg>',
  ])("drops the link target in %p", (html) => {
    expect(sanitizeArticle(html)).not.toMatch(/href/i);
  });

  test("drops use, foreignObject, set, base, meta, form, iframe and srcdoc", () => {
    const clean = sanitizeArticle(
      '<svg><use href="#a"/><set attributeName="href" to="javascript:1"/><foreignObject><div>x</div></foreignObject></svg>' +
        '<base href="//evil.test/"><meta http-equiv="refresh" content="0;url=//evil.test">' +
        '<form action="//evil.test"><input name="x"></form><iframe srcdoc="<script>1</script>"></iframe>',
    );
    for (const bad of [
      "<use",
      "<set",
      "foreignObject",
      "<base",
      "<meta",
      "<form",
      "<iframe",
      "srcdoc",
      "action",
    ]) {
      expect(clean).not.toContain(bad);
    }
  });

  test("drops style, event attributes and target", () => {
    const clean = sanitizeArticle(
      '<p style="background:url(//evil.test)" onclick="x()"><a href="https://ok.test" target="_blank">x</a></p>',
    );
    expect(clean).toBe('<p><a href="https://ok.test">x</a></p>');
  });

  test("drops name, so nothing can clobber a document property", () => {
    expect(sanitizeArticle('<a name="cookie" href="mailto:a@b.test">x</a>')).not.toContain("name=");
  });

  test("escapes text that looks like markup inside title", () => {
    const clean = sanitizeArticle("<title>&lt;/title&gt;&lt;img src=x onerror=alert(1)&gt;</title>");
    expect(clean).not.toContain("</title><img");
    expect(clean).not.toContain("<img");
  });
  test("components are a closed list, and a style attribute never survives", () => {
    const clean = sanitizeArticle(
      '<div data-component="stats" style="color:red"><p>a</p></div><div data-component="evil"><p>b</p></div>',
    );
    expect(clean).toContain('data-component="stats"');
    expect(clean).not.toContain("evil");
    expect(clean).not.toContain("style");
  });
});

describe("output parses back to the tree that was checked", () => {
  const reparse = unified().use(rehypeParse, { fragment: true }).use(rehypeStringify);
  const nested = '<title><a title="</title><i data-x=1>">x</a></title>';

  test.each([
    `<p>a</p><math>${nested}</math><p>b</p>`,
    `<math><mtext>${nested}</mtext></math>`,
    `<svg><desc><math>${nested}</math></desc></svg>`,
    `<svg><title><math>${nested}</math></title></svg>`,
    `<svg>${nested}</svg>`,
    nested,
    '<svg><title>A chart</title><desc>Bars</desc><path d="M0 0"/></svg>',
    '<p data-block="a">Hi<script>alert(1)</script></p><style>body{display:none}</style>',
    '<h2 id="a" data-block="a">T</h2><table><tr><td align="left">x</td></tr></table>',
  ])("%p", (html) => {
    const once = sanitizeArticle(html);
    expect(String(reparse.processSync(once))).toBe(once);
    expect(sanitizeArticle(once)).toBe(once);
  });

  test("math goes with everything inside it", () => {
    expect(sanitizeArticle("<p>a</p><math><mi>x</mi><title>t</title></math><p>b</p>")).toBe(
      "<p>a</p><p>b</p>",
    );
  });
});
