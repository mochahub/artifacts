import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

export const templateRows = [
  [
    ["design-review", "brief"],
    ["design-review", "step-1"],
    ["design-review", "step-2"],
    ["design-review", "step-3"],
    ["design-review", "variant-a"],
    ["design-review", "variant-b"],
    ["presentation", "title"],
    ["presentation", "section"],
  ],
  [
    ["presentation", "statement"],
    ["presentation", "numbers"],
    ["presentation", "trend"],
    ["case-study", "cover"],
  ],
  [
    ["prd", "cover"],
    ["rfc", "cover"],
    ["research-report", "cover"],
    ["weekly-status", "cover"],
  ],
] as const;

export async function magick(...args: string[]) {
  const result = Bun.spawn(["magick", ...args], { stdout: "ignore", stderr: "inherit" });
  if ((await result.exited) !== 0) throw new Error("ImageMagick could not compose a capture");
}

export type Shot = "desktop" | "thread" | "home" | "pin" | "quote" | "compare";

const captions = [
  ["A new version waits", "The agent publishes. Reviewers see what changed."],
  ["Pin a comment", "On a screen, from a phone or desktop."],
  ["Quote a passage", "Plans and research take comments too."],
  ["See what the fix changed", "Compare any two versions, down to the region."],
];

export function stage(shots: Record<Shot, Buffer>, hero: boolean) {
  const img = (name: Shot) => `<img src="data:image/png;base64,${shots[name].toString("base64")}" alt="">`;
  const phone = (name: Shot) => `<div class="phone">${img(name)}</div>`;
  const body = hero
    ? `<div class="desktop"><div class="chrome"><i></i><i></i><i></i><span>artifacts.example.com</span></div>${img("desktop")}</div>${phone("thread")}`
    : (["home", "pin", "quote", "compare"] as const)
        .map((name, i) => {
          const [title, text] = captions[i] ?? [];
          return `<div class="step">${phone(name)}<h2><b>${i + 1}</b> ${title}</h2><p>${text}</p></div>`;
        })
        .join("");
  return `<!doctype html><meta charset="utf-8"><style>
    * { box-sizing: border-box; }
    body { margin: 0; display: flex; gap: 41px; padding: 61px; background: #18181a; color: #faf9f7; font-family: system-ui, sans-serif; }
    body.hero { gap: 42px; background: #cb760d; }
    img { display: block; width: 100%; }
    .desktop { width: 1241px; height: 820px; overflow: hidden; border: 2px solid #3a3838; border-radius: 20px; background: #1b1b1e; }
    .desktop img { height: 775px; object-fit: cover; }
    .chrome { height: 43px; display: flex; align-items: center; gap: 8px; padding: 0 15px; color: #c7c5c9; font-size: 15px; position: relative; }
    .chrome i { width: 12px; height: 12px; border-radius: 50%; background: #47464a; }
    .chrome span { position: absolute; inset-inline: 0; text-align: center; }
    .phone { width: 388px; padding: 11px; border: 2px solid #373639; border-radius: 57px; background: #080809; overflow: hidden; }
    .phone img { border-radius: 44px; }
    .step { width: 388px; }
    h2 { font: bold 28px Georgia, serif; margin: 24px 0 9px; }
    h2 b { color: #ffb048; font-size: 26px; }
    p { margin: 0; max-width: 366px; color: #c1bec5; font-size: 20px; line-height: 1.43; }
  </style><body class="${hero ? "hero" : "review"}">${body}</body>`;
}

export async function composeTemplates(temp: string, titles: ReadonlyMap<string, string>) {
  const width = 2368;
  const gutter = 15;
  const background = "#1b1c1f";
  const rows: string[] = [];
  for (const [i, row] of templateRows.entries()) {
    const files = row.map(([template, frame]) => {
      const dir = titles.get(template);
      if (!dir) throw new Error(`Missing rendered template: ${template}`);
      return join(dir, ".artifacts/render", `${frame}.1x.png`);
    });
    const identify = Bun.spawn(["magick", "identify", "-format", "%w %h\n", ...files]);
    const geometry = await new Response(identify.stdout).text();
    if ((await identify.exited) !== 0) throw new Error("Could not measure template frames");
    const ratios = geometry
      .trim()
      .split("\n")
      .map((line) => {
        const [w, h] = line.split(" ").map(Number);
        if (!w || !h) throw new Error("Invalid template frame dimensions");
        return w / h;
      });
    const contentWidth = width - gutter * (files.length - 1);
    const scale = contentWidth / ratios.reduce((sum, ratio) => sum + ratio, 0);
    const height = Math.round(scale);
    let right = 0;
    const args = files.flatMap((file, index) => {
      const ratio = ratios[index];
      if (!ratio) throw new Error(`Missing dimensions for ${file}`);
      const left = right;
      right += ratio * scale;
      const frameWidth = Math.round(right) - Math.round(left);
      return [
        ...(index ? ["(", "-size", `${gutter}x${height}`, `xc:${background}`, ")"] : []),
        "(",
        file,
        "-resize",
        `${frameWidth}x${height}!`,
        ")",
      ];
    });
    const output = join(temp, `template-row-${i}.png`);
    await magick(...args, "+append", output);
    rows.push(output);
  }
  await magick(
    ...rows.flatMap((row, index) =>
      index ? ["(", "-size", `${width}x${gutter}`, `xc:${background}`, ")", row] : [row],
    ),
    "-append",
    "-bordercolor",
    background,
    "-border",
    "16",
    "-strip",
    "-quality",
    "86",
    join(temp, "templates.webp"),
  );
}

export async function installImages(repo: string, temp: string) {
  const output = join(repo, "docs/images");
  await mkdir(output, { recursive: true });
  for (const name of ["hero.jpg", "review-loop.jpg", "templates.webp"]) {
    await copyFile(join(temp, name), join(output, name));
  }
}
