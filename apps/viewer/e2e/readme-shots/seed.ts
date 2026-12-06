import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export const company = "Brindledot Studio";
export const agent = "Ibis";
export const owner = { name: "Neri Valefern", email: "neri@example.com", password: "A local owner password" };
export const reviewer = { name: "Ossa Reedmere", email: "ossa@example.com" };
export const camera = "/kestrelglass/field-camera";
export const pinned = "Can we brighten the stop labels for daylight?";
export const quote = "four of six testers lost the subject";
export const fixed = "Raised the contrast on both groups of stop labels.";
export const research = `${camera}/research`;
export const exposure = `${camera}/mocks#frame=exposure-picker`;

const landscape = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 393 580">
  <defs>
    <linearGradient id="sky" x2="0" y2="1" gradientUnits="objectBoundingBox">
      <stop stop-color="#38585c"/><stop offset="1" stop-color="#e3a673"/>
    </linearGradient>
    <linearGradient id="water" x2="0" y2="1" gradientUnits="objectBoundingBox">
      <stop stop-color="#c99c74"/><stop offset="1" stop-color="#2a4c4b"/>
    </linearGradient>
    <pattern id="ripples" width="89" height="29" patternUnits="userSpaceOnUse">
      <path d="M2 4h31m13 12h29m-50 8h18m42-4h6" fill="none" stroke="#fff0c3" opacity=".3"/>
    </pattern>
  </defs>
  <path fill="url(#sky)" d="M0 0h393v580H0z"/>
  <circle cx="273" cy="147" r="48" fill="#ffda94"/>
  <path fill="#e1b695" opacity=".66" d="m0 149 141-10 22 3-57 7zm207-31 186-8v4l-110 6z"/>
  <path fill="#746b68" d="m0 214 67-51 37 16 32-33 70 63 47-27 19 15 50-45 71 39v166H0z"/>
  <path fill="#4c5d5a" d="m0 231 39-12 45 13 50-28 51 18 42-11 55 30 61-26 50 11v127H0z"/>
  <path fill="#d6b099" opacity=".82" d="m108 175 28-29 24 22-18-5-8 6-6-8zm190-1 24-22 26 14-17-1-8-6-10 10z"/>
  <path fill="url(#water)" d="M0 273q134 16 235-5 81-17 158 1v311H0z"/>
  <path fill="url(#ripples)" opacity=".62" d="M0 273h393v307H0z"/>
  <path fill="#ddbd83" opacity=".55" d="M257 276h36l-19 6 53 3-78 5 57 5-29 8 70 3-97 4 24 6-45 2 13-14-16-1 49-14-43-4z"/>
  <path fill="#223d37" d="M0 256q55-7 101 27-65 9-101 34zm393-18q-40 24-87 29l87 35zM0 420q63 30 117 32 68 0 124 128H0z"/>
  <g fill="none" stroke="#172c29" stroke-linecap="round">
    <path stroke-width="3" d="M23 580 18 466m28 114L36 488m25 92L70 460m25 120L85 480m33 100 9-77m17 77-4-69m197 69 16-103m22 103-3-91m21 91-8-130"/>
    <path stroke-width="7" d="M18 472v-18m18 42v-20m33-10 2-18m15 38-3-22m44 45 2-18m223-10 2-17m18 26v-19m13-16v-21"/>
  </g>
  <path d="M180 154q8-6 16 0 7-5 15 1m-53 6q5-3 9 0 5-3 11 0" fill="none" stroke="#3e4140" stroke-width="2"/>
</svg>`;

const cameraStyles = `
.camera { position:relative; width:393px; height:760px; overflow:hidden; background:#151719; color:#f4f1e9; font:18px system-ui,sans-serif; }
.photo { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; object-position:center top; }
.camera[data-frame="live-view"] .photo { filter: hue-rotate(-12deg) saturate(.74); object-position: center 45%; }
.camera[data-frame="focus-peaking"] .photo { filter: hue-rotate(19deg) brightness(.85); object-position: center 15%; }
.meter { position:absolute; top:22px; left:20px; right:20px; display:flex; justify-content:space-between; font-size:14px; font-weight:650; }
.focus { position:absolute; top:185px; left:151px; width:88px; height:88px; border:1px solid #ffe7af; }
.panel { position:absolute; bottom:0; left:0; right:0; padding:24px; background:#1b1d1e; border-top:1px solid #53514a; }
.panel h2 { margin:0; font-size:23px; }
.readout { display:block; margin:12px 0 20px; text-align:center; color:#ffc76f; font:700 50px/1 system-ui,sans-serif; }
.stops { display:flex; justify-content:space-between; align-items:flex-start; width:225px; margin:0 auto 20px; text-align:center; font-size:14px; font-weight:650; }
.stops div { display:flex; gap:8px; }
.group span::before { content:""; display:block; width:1px; height:10px; margin:0 auto 6px; background:#8d8d83; }
.group { color:#f4f1e9; }
.draft .group { color:#888479; }
.stops strong { color:#ffc76f; }
.stops strong::before { content:""; display:block; width:2px; height:10px; margin:0 auto 6px; background:#ffc76f; }
.setting { display:flex; justify-content:space-between; padding:13px 0; border-top:1px solid #434542; font-size:15px; }
.setting span { color:#c6c3ba; }
.modes { display:flex; justify-content:space-around; color:#ffce80; font-size:15px; margin-bottom:20px; }
.shutter { display:block; width:48px; height:48px; margin:auto; border-radius:50%; background:#f3efe4; border:5px double #1b1d1e; }
`;

function screen(id: string, title: string, panel: string, draft = false) {
  return `<section class="camera${draft ? " draft" : ""}" data-frame="${id}" data-device="none" data-title="${title}">
  <img class="photo" src="marsh.svg" alt="Illustration of sunset over a tidal marsh">
  <div class="meter"><span>RAW · 35 mm</span><span>82% ▰</span></div>
  <div class="focus"></div>
  <div class="panel">${panel}</div></section>`;
}

const controls =
  '<div class="modes"><span>1/250</span><span>ƒ/4</span><span>ISO 200</span></div><span class="shutter"></span>';

export async function writeCamera(dir: string, version: 1 | 2) {
  await mkdir(dir, { recursive: true });
  await Promise.all([
    Bun.write(
      join(dir, "artifact.json"),
      JSON.stringify({
        project: "kestrelglass",
        projectName: "Kestrelglass",
        slug: "field-camera",
        type: "design",
        title: "Kestrelglass field camera",
        summary: "Live view and exposure controls for a pocket camera remote.",
        pages: [
          {
            id: "mocks",
            kind: "canvas",
            title: "Mocks",
            boards: [{ id: "shoot", title: "Shoot", src: "shoot.html" }],
            styles: ["camera.css"],
          },
          { id: "research", kind: "article", title: "Live view latency", src: "research.md" },
          { id: "live", kind: "prototype", title: "Camera preview", src: "live.html", device: "iphone" },
        ],
      }),
    ),
    Bun.write(join(dir, "camera.css"), cameraStyles),
    Bun.write(join(dir, "marsh.svg"), landscape),
    Bun.write(
      join(dir, "live.html"),
      `<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1"><title>Kestrelglass camera preview</title>
      <link rel="stylesheet" href="camera.css"><style>body{margin:0}.camera{width:100vw;height:100dvh}</style>
      <body>${screen("live-view", "Live view", controls)}</body></html>`,
    ),
    Bun.write(
      join(dir, "shoot.html"),
      [
        screen("live-view", "Live view", controls),
        screen(
          "exposure-picker",
          "Exposure picker",
          `<h2>Shutter speed</h2><output class="readout">1/250</output>
        <div class="stops"><div class="group"><span>1/60</span><span>1/125</span></div><strong>1/250</strong><div class="group"><span>1/500</span><span>1/1000</span></div></div>
        <div class="setting">Mode <span>Manual</span></div><div class="setting">Auto ISO limit <span>6400</span></div>`,
          version === 1,
        ),
        screen(
          "focus-peaking",
          "Focus peaking",
          '<h2>Focus peaking</h2><div class="setting">Highlight <span>Amber</span></div><div class="setting">Sensitivity <span>Medium</span></div><div class="setting">Magnification <span>5×</span></div>',
        ),
      ].join("\n"),
    ),
    Bun.write(
      join(dir, "research.md"),
      `# Live view latency

How much delay photographers notice between the camera and the phone, and where it comes from.

## Findings

At the marsh, the direct connection kept the preview about 170 ms behind the viewfinder. A relay through the field hub added another 90 ms.

Manual focus is where people felt it. At the longer delay, ${quote} while adjusting focus against the reeds.

Locking focus before review kept the preview steady. The delay mattered less when photographers used a tripod.

## Open questions

When does the preview fall back to the field hub?
`,
    ),
  ]);
}

export async function writeFieldNotes(dir: string) {
  await mkdir(dir, { recursive: true });
  await Promise.all([
    Bun.write(
      join(dir, "artifact.json"),
      JSON.stringify({
        project: "fieldwork",
        projectName: "Fieldwork",
        slug: "dusk-study",
        type: "docs",
        title: "Dusk field study",
        summary: "Observations from two evenings testing the camera at the marsh.",
        pages: [{ id: "notes", kind: "article", src: "notes.md" }],
      }),
    ),
    Bun.write(
      join(dir, "notes.md"),
      "# Dusk field study\n\n![A sunset over the marsh](marsh.png)\n\nThe reed bank is a good place to test focus peaking. The signal weakens behind the ridge.\n",
    ),
    Bun.write(join(dir, "marsh.svg"), landscape.replace('viewBox="0 0 393 580"', 'viewBox="0 98 393 217"')),
  ]);
}
