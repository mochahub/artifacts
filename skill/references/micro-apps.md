# Micro apps

An artifact can be pages, or a small app: a frontend, an optional backend and an optional data folder.

## The sandbox

A live frame or prototype runs in `<iframe sandbox="allow-scripts">`, without `allow-same-origin`, under a strict Content Security Policy. Its origin is `null`.

Lint reads the source, and `artifacts render` doesn't run a prototype, so most of what follows only shows up when the page runs. Test it with `artifacts dev`, which uses the real viewer, the same sandbox and the same policy. Open `/<project>/<slug>/<page>` on the link it prints, and watch the console. That link is only for your test. The data store works there too, but it never answers in an iframe of your own. Hand people the published link.

- **Storage:** `localStorage`, `sessionStorage`, `indexedDB` and `document.cookie` throw `SecurityError`. Lint refuses those words in your pages and scripts, even behind a guard or in a comment. Use the data store.
- **Canvas:** drawing a plain `<img>` taints the canvas, so `getImageData` and `toDataURL` throw `SecurityError`. Set `img.crossOrigin = "anonymous"` before `src`, or `fetch` the file and pass the blob to `createImageBitmap`.
- **History:** `replaceState` and `pushState` can change the query or the hash. Changing the path throws `SecurityError` in Safari but not in Chromium, so routers that use paths break on an iPhone. Wrap these calls in `try`.
- **URL:** the page always starts with no query or hash. Nothing in the viewer's URL reaches it. Don't put a query in `src`: lint passes, but the viewer encodes the `?` into the file name and the page isn't found.
- **Network:** by default, scripts, styles, fonts, images, media and `fetch` load only from the artifact's own files, so ship what you need in the bundle. An org admin or owner can allowlist exact `https://` origins org-wide for live artifact images, media and browser `fetch()` (`img-src`, `media-src`, `connect-src`) via `artifacts_trusted_origins_add` / `artifacts_trusted_origins_list` / `artifacts_trusted_origins_remove` or `artifacts org trusted-origins`. Scripts, styles, fonts, iframes and offline renders/covers stay closed, and the target host still enforces its own CORS headers. Test locally with `artifacts dev --trusted-origin https://...` (repeatable).
- **Files:** only files named by a page, a stylesheet, an import or a `fetch("literal")` get published. A path built in JavaScript isn't found, so name those files in the HTML too.
- **Code:** `eval`, `new Function`, workers and service workers fail. Compile before you publish; a compiler that writes JavaScript in the browser won't work.
- **WebAssembly:** works, from a `.wasm` file in the bundle. Many players fetch theirs from a CDN, which is blocked, so copy the file in, point the player at it, and name it in the HTML so it gets published. Threads don't work.
- **Rive:** `.riv` files play with Rive's own player, embedded pictures included. Copy `rive.js` and `rive.wasm` from the same version of `@rive-app/canvas` (`npm pack @rive-app/canvas`), and name both the `.wasm` and each `.riv` in a `link`:

  ```html
  <link rel="preload" as="fetch" crossorigin href="vendor/rive/rive.wasm">
  <link rel="preload" as="fetch" crossorigin href="media/hero.riv">
  <canvas id="hero" width="600" height="600" style="max-width:100%;height:auto"></canvas>
  <script src="vendor/rive/rive.js"></script>
  <script>
    rive.RuntimeLoader.setWasmUrl(new URL("vendor/rive/rive.wasm", location.href).href);
    new rive.Rive({ src: "media/hero.riv", canvas: document.getElementById("hero"), autoplay: true });
  </script>
  ```

  Pictures and fonts that a `.riv` loads from Rive's CDN are blocked: export it with them embedded. If `rive.wasm` won't load, as on some old browsers, the player tries `rive_fallback.wasm` from a CDN, which is blocked too: to cover those, ship that file the same way and pass its address to `rive.RuntimeLoader.setWasmFallbackUrl`. The library cover is captured as the page loads, before the player draws, so give the canvas a still picture as its CSS background and clear it in `onLoad`.

  Publish it with the CLI, or with `artifacts pack` and `artifacts_publish_prepare`. `artifacts_publish_page` is a poor fit: the player alone is 3.1 MB of its 5 MB, all sent as base64.
- **Dialogs and forms:** `alert` does nothing and `confirm` returns `false`. `window.open` returns `null`. A form never submits, so handle `submit` in JavaScript and call `preventDefault()`.
- **Links:** an ordinary `<a href>` works, and the viewer carries it out, so a page owns its navigation. Use plain links, not scripts: `window.open`, `target` and `download` do nothing, and the viewer follows a link only when someone pressed it.

  | The link                                                                                           | What happens                                                                                    |
  | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
  | `href="process.html"` or `href="process.html#cast"`, another page's file                           | The viewer opens that page, at that place: its address, comments and Back follow.               |
  | `href="stills"`, the id of a page with no file (canvas, gallery, article)                          | The viewer opens that page.                                                                     |
  | `href="https://cloud.example/s/abc"`, another site, or `mailto:`                                   | Opens in a new tab.                                                                             |
  | `href="/api/artifacts/<id>/files/shared/<name>"`, a file in the file store, from the root, no host | Saves the file, whatever its type.                                                              |
  | `href="/project/slug"`, another artifact or space, from the root                                   | Opens that place in the viewer. Settings, sign-in, share and invite links are refused.          |
  | `href="#notes"`, or a file of the bundle that is no page                                           | Stays in the frame. A bare image or video opened this way has no way back: show it on the page. |

  A file a page links to is published with it, and lint warns about a link that names no file or page (`links/missing`). The viewer lists no pages for an artifact made only of free-form ones, so link every page from the first page and back again. Going from one to the next only navigates the frame, so it is quick, and Back works.
- **Layout:** free-form pages (`"kind": "prototype"`, `"device": "none"`) fill the frame on both desktop and phone, with no tabs or 480 px width cap. The viewer's own 44 px bar sits above the frame, with the way Home, the space, the title and a More menu for comments, versions and sharing; on a desktop its sidebar can sit to the left. Nothing of the viewer's lies over the page, so no part of it has to stay clear, and it needs no Home link or title bar for the viewer's sake. `100vh` means the frame's height, and the frame's width changes when someone opens or hides the sidebar. Use the full desktop width cleanly (wide tables, comparison grids, side-by-side visuals, charts) and stack cleanly at 393 px phone width.
- **Time:** the frame's files stop loading 2 hours after it opens, until the viewer reloads it. Load what you need up front.
- **Comments:** free-form (`prototype`) pages **do** support pinned comments directly on the page via the viewer's More menu (Comment mode). Give every reviewable section, table, row, figure, card or slide a stable `data-anchor="id"` attribute so comments stay attached across versions. Never fall back to or add a Markdown `article` page just to enable comments. Opening a comment from the list scrolls the page to it. A page that hides parts of itself, such as tabs or a deck, gets a bubbling `artifacts:show` event on the commented element first: listen for it and show that part (for tabs, `document.addEventListener("artifacts:show", (event) => { const panel = event.target.closest(".tab-panel"); if (panel) openTab(panel); })`). Closed `<details>` open by themselves.

## The data store

Use it from a live frame or prototype. Never use `localStorage`, cookies or your own server.

```js
import { data } from "./vendor/artifacts-kit/data.js";

const { value, etag } = (await data.shared.get("votes")) ?? { value: {} };
await data.shared.put("votes", next, { ifMatch: etag });
await data.shared.update("votes", (v) => ({ ...v, a: 1 }));
await data.me.put("draft", { schema: 1, text });
for await (const key of data.me.list("todos/")) console.log(key);
```

- `shared` is one copy for everyone. `me` is one copy per person.
- Values are JSON, up to 64 KB. Keys use `A-Za-z0-9._/-`.
- `data.me.files.put(name, blob)`, `.url(name)`, `.list()` and `.delete(name)` store files.
- Keep a `schema` number in stored values, because data outlives versions.

**Fixtures** feed renders, so pictures don't depend on what reviewers clicked: `fixtures/data.json` is `{ "shared": {...}, "me": {...} }`.

## Backends

Add one only when the store isn't enough, such as hiding votes until everyone has voted.

```ts
// api/index.ts
import { caller } from "../vendor/artifacts-kit/backend.js";

export default {
  async fetch(request, env) {
    const who = caller(request); // { id, name, kind, canComment, isPublisher }
    const votes = (await env.DATA.get("votes")) ?? {};
    if (request.method === "POST") {
      votes[who.id] = (await request.json()).choice;
      await env.DATA.put("votes", votes);
    }
    return Response.json(votes);
  },
};
```

A backend may import its own files and installed packages. Any other file outside the artifact's folder stops the build (`files/outside`), because what it imports gets published, and Bun macros are off.

Declare it with `"backend": { "src": "api/index.ts" }`, and call it from the frontend with a relative URL: `fetch("api/votes")`.

A backend has only `env.DATA`. It has no network, timers, file system or secrets, and gets 10 seconds and 64 MB. Writes are refused for people who can only view. `artifacts logs` shows its console output.
