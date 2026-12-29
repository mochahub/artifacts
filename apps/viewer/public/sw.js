// The service worker (06). Versions never change, so what's been opened is kept and works offline.
// It's served as it is, so cache names, the tapped-note key, the path check and the URL shapes are
// copies of notify.ts and paths.ts. src/sw.test.ts fails if they drift.
const SHELL = "shell-v1";
const CONTENT = "content-v1";
const API = "api-v1";
const MAX_CONTENT = 1500;
const MAX_API = 300;

// These change with the session, are a stream, or aren't worth keeping. The lists of people, teams,
// tokens, invites and who an artifact is shared with are never kept: they name other people, and a
// worker's answer isn't tied to whoever asked.
const NEVER =
  /^\/api\/(?:connectors|events|images|profile|auth|me\/|push|health|search|tokens|people|teams|shares|org|invites|reset|device|recover|setup|publish|deleted|projects\/[^/]+\/access|artifacts\/[^/]+\/(?:access|link|teams|data|data-export|files|logs|content-token)(?:\/|$))/;
const ASSETS = /^\/assets\//;
const RENDER = /^\/api\/artifacts\/[^/]+\/r\/[0-9a-f]{64}$/;
const ARTICLE = /^\/api\/artifacts\/[^/]+\/v\/\d+\//;
// A refusal on these means this device has lost the artifact, so what it kept goes too.
const ACCESS = /^\/api\/(artifacts\/(by-slug\/[^/]+\/[^/]+|[0-9a-f-]{36})|s\/[^/]+|me)$/;

// Where the last tapped notification leads, kept for the app to collect (notify.ts).
const TAPPED = "/tapped-notification";

const forget = () => Promise.all([API, CONTENT].map((name) => caches.delete(name)));

/** Never fails a page: a full disk means something isn't kept, not that it isn't shown. */
const keep = async (name, request, response, limit) => {
  try {
    const cache = await caches.open(name);
    await cache.put(request, response);
    if (!limit) return;
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - limit)).map((key) => cache.delete(key)));
  } catch {}
};

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.add("/"))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const cacheFirst = async (request, name, limit, fetchFrom = request) => {
  const hit = await (await caches.open(name)).match(request);
  if (hit) return hit;
  const response = await fetch(fetchFrom);
  if (response.ok) keep(name, request, response.clone(), limit);
  return response;
};

const networkFirst = async (request, url) => {
  try {
    const response = await fetch(request);
    if (response.ok) keep(API, request, response.clone(), MAX_API);
    else if ([401, 403, 404, 410].includes(response.status) && ACCESS.test(url.pathname)) await forget();
    return response;
  } catch (error) {
    const hit = await (await caches.open(API)).match(request);
    if (hit) return hit;
    throw error;
  }
};

const page = async (request) => {
  try {
    const response = await fetch(request);
    // The same page for every address, so the offline copy follows each deploy.
    if (response.ok) keep(SHELL, "/", response.clone());
    return response;
  } catch {
    return (await caches.open(SHELL)).match("/");
  }
};

// What Android's share menu sent, for the page that asks where it goes. It stays in the worker's memory
// for five minutes, is handed over once, and is never cached.
const SHARE_MS = 5 * 60_000;
const SHARE_MAX = 11 * 1024 * 1024;
const shares = new Map();
const takeShare = async (request, url) => {
  for (const [id, { until }] of shares) if (until < Date.now()) shares.delete(id);
  // The bytes as they came: writing the form out again would change the text's line breaks.
  const body = await request.arrayBuffer();
  const type = request.headers.get("Content-Type") ?? "";
  const id = crypto.randomUUID();
  // Too much to hold: the page says it's gone, and offers the form.
  if (body.byteLength <= SHARE_MAX && shares.size < 8)
    shares.set(id, { body, type, until: Date.now() + SHARE_MS });
  return Response.redirect(`${url.origin}/inbox/share?share=${id}`, 303);
};
const giveShare = (id) => {
  const share = shares.get(id);
  shares.delete(id);
  return share && share.until > Date.now()
    ? new Response(share.body, { headers: { "Content-Type": share.type, "Cache-Control": "no-store" } })
    : new Response(null, { status: 410 });
};

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;
  if (request.method === "POST" && url.pathname === "/inbox/share") {
    event.respondWith(takeShare(request, url));
    return;
  }
  if (request.method !== "GET") return;
  if (url.pathname.startsWith("/_shared-source/")) {
    event.respondWith(Promise.resolve(giveShare(url.pathname.split("/").pop())));
    return;
  }
  // Video and audio ask for ranges, which a whole-file cache can't answer.
  if (request.headers.has("range") || NEVER.test(url.pathname)) return;
  // Opening one of the API's own addresses is a download, never the app's page.
  if (request.mode === "navigate" && url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") event.respondWith(page(request));
  else if (ASSETS.test(url.pathname)) event.respondWith(cacheFirst(request, SHELL));
  else if (RENDER.test(url.pathname) && request.destination === "image") {
    event.respondWith(cacheFirst(request, CONTENT, MAX_CONTENT, `${url.pathname}?via=app`));
  } else if (ARTICLE.test(url.pathname)) event.respondWith(cacheFirst(request, CONTENT, MAX_CONTENT));
  else if (url.pathname.startsWith("/api/") && request.cache !== "no-cache") {
    event.respondWith(networkFirst(request, url));
  }
});

// Safari drops a subscription whose push shows nothing, so even an unreadable one shows something.
const readPush = (event) => {
  try {
    return event.data?.json() ?? {};
  } catch {
    return {};
  }
};

// Only a path on this site: the address came over the network, and openWindow would follow any.
const ownPath = (value) =>
  typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !/[\\\s]/.test(value)
    ? value
    : "/";

self.addEventListener("push", (event) => {
  const message = readPush(event);
  event.waitUntil(
    self.registration.showNotification(message.title ?? "Artifacts", {
      body: message.body,
      tag: message.tag,
      icon: "/icon-192.png",
      data: { url: ownPath(message.url) },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = ownPath(event.notification.data?.url);
  // iOS brings a Home Screen app back with its old page, and its window can ignore navigate() and
  // openWindow() can land on the start page, so the app is told where to go and goes there itself.
  const left = keep(SHELL, TAPPED, new Response(JSON.stringify({ url, at: Date.now() })));
  event.waitUntil(
    Promise.all([
      left,
      self.clients.matchAll({ type: "window" }).then(async ([open]) => {
        if (!open) return self.clients.openWindow(url);
        await left;
        open.postMessage("tapped");
        return open.focus();
      }),
    ]),
  );
});
