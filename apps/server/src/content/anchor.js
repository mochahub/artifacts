(() => {
  const parent = window.parent;
  if (parent === window) return;

  const doc = document;
  const all = (s) => doc.querySelectorAll(s);
  const send = (kind, body) => parent.postMessage({ artifacts: 1, kind, ...body }, "*");
  const clamp = (n) => Math.min(1, Math.max(0, n));
  const box = ({ left, top, width, height }) => ({ left, top, width, height });
  const scrolling = () => doc.scrollingElement ?? doc.documentElement;

  function cssPath(el) {
    const parts = [];
    for (let n = el; n && parts.length < 6; n = n.parentElement) {
      if (n.id) {
        const id = `#${CSS.escape(n.id)}`;
        if (all(id).length === 1) {
          parts.unshift(id);
          break;
        }
      }
      let i = 1;
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) {
        if (s.localName === n.localName) i++;
      }
      parts.unshift(`${CSS.escape(n.localName)}:nth-of-type(${i})`);
    }
    const path = parts.join(" > ");
    const matches = all(path);
    return path.length <= 500 && matches.length === 1 && matches[0] === el ? path : null;
  }

  function pick(at) {
    if (!Number.isFinite(at?.x) || !Number.isFinite(at?.y)) return null;
    const hit = doc.elementFromPoint(at.x, at.y);
    if (!hit) return null;
    const marked = hit.closest("[data-anchor]");
    const id = marked?.getAttribute("data-anchor");
    const stable = id && id.length <= 500;
    const el = stable ? marked : hit;
    const path = stable ? id : cssPath(el);
    if (!path) return null;
    const box = el.getBoundingClientRect();
    const exact = window.getSelection()?.toString().trim().slice(0, 500);
    const { scrollTop, scrollHeight } = scrolling();
    return {
      type: "dom",
      path,
      x: clamp((at.x - box.left) / (box.width || 1)),
      y: clamp((at.y - box.top) / (box.height || 1)),
      scroll: clamp(scrollTop / (scrollHeight || 1)),
      ...(exact ? { quote: { exact, prefix: "", suffix: "" } } : {}),
    };
  }

  function marks() {
    const marked = new Map();
    for (const el of all("[data-anchor]")) {
      const id = el.getAttribute("data-anchor");
      if (!marked.has(id)) marked.set(id, el);
    }
    return marked;
  }

  function find(anchor, marked) {
    if (anchor?.type !== "dom" || typeof anchor.path !== "string") return;
    try {
      const matches = marked.has(anchor.path) ? [marked.get(anchor.path)] : all(anchor.path);
      if (matches.length === 1) return matches[0];
    } catch {}
  }

  const rect = (el) => (el?.getClientRects().length ? box(el.getBoundingClientRect()) : null);

  // How far to scroll for a point to show between two edges: nothing when it does already, else its
  // element goes in the middle, as far as the point allows.
  function shift(at, middle, from, to, pad) {
    const low = from + pad;
    const high = Math.max(low, to - pad);
    return at >= low && at <= high ? 0 : at - Math.min(high, Math.max(low, at - middle + (from + to) / 2));
  }

  // Brings a comment's place into the part of the frame no sheet covers: `view` is that share of its height.
  function reveal(anchor, el, view) {
    const { innerWidth: width, innerHeight } = window;
    const height = innerHeight * view;
    const root = scrolling();
    const style = (n) => window.getComputedStyle(n);
    // A page that doesn't let the reader scroll isn't scrolled: they couldn't get back.
    const locked = [doc.documentElement, doc.body].some((n) => /hidden|clip/.test(style(n).overflowY));
    const behavior = "instant";
    if (!rect(el)) {
      const top = (anchor?.scroll ?? 0) * root.scrollHeight + (innerHeight - height) / 2;
      if (!locked) root.scrollTo({ top, behavior });
      return;
    }
    for (let n = el; n && style(n).position !== "fixed"; n = n.parentElement) {
      const up = n.parentElement;
      const isRoot = !up || up === root;
      if (isRoot ? locked : !/auto|scroll/.test(style(up).overflow)) continue;
      const r = rect(el);
      const b = isRoot ? { left: 0, top: 0, width, height } : rect(up);
      const bottom = Math.min(height, b.top + b.height);
      const pad = b.height * 0.15;
      (isRoot ? root : up).scrollBy({
        left: shift(r.left + r.width * anchor.x, r.left + r.width / 2, b.left, b.left + b.width, 0),
        top: shift(r.top + r.height * anchor.y, r.top + r.height / 2, Math.max(0, b.top), bottom, pad),
        behavior,
      });
      if (isRoot) return;
    }
  }

  // Held for a moment, because the page moves under it: a sheet narrows the frame, a picture loads. Until
  // the reader does something themselves.
  let held;
  function show(anchor, view) {
    const el = find(anchor, marks());
    for (let n = el; n; n = n.parentElement) if (n.localName === "details") n.open = true;
    // A page that shows one part at a time, such as a deck, turns to this one.
    el?.dispatchEvent(new CustomEvent("artifacts:show", { bubbles: true }));
    const hold = () => reveal(anchor, el, view);
    held = hold;
    hold();
    layout();
    window.setTimeout(() => {
      if (held === hold) held = undefined;
    }, 2000);
  }
  for (const kind of ["wheel", "touchstart", "mousedown", "keydown"])
    window.addEventListener(kind, () => (held = undefined), { capture: true, passive: true });

  // Links. A sandboxed frame can't open a site, save a file or change the viewer's address, so a followed
  // link goes to the viewer, once it says it takes them. Until then a link is the browser's.
  let takesLinks = false;
  send("link.hello");
  doc.addEventListener("click", (e) => {
    if (!takesLinks || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
      return;
    const a = e.target?.closest?.("a[href]");
    const href = a?.getAttribute("href");
    // An SVG link's href isn't text, and "#top" is a jump within this page.
    if (typeof href !== "string" || typeof a.href !== "string" || /^\s*(#|$)/.test(href)) return;
    let url;
    try {
      url = new URL(href, doc.baseURI);
    } catch {
      return;
    }
    const at = window.location;
    if (!/^(https?|mailto):$/.test(url.protocol)) return;
    if (url.hash && url.origin === at.origin && url.pathname === at.pathname && url.search === at.search)
      return;
    e.preventDefault();
    send("link", { href: url.href });
  });

  window.addEventListener("message", ({ source, data }) => {
    if (source !== parent || data?.artifacts !== 1) return;
    if (data.kind === "link.ready") takesLinks = true;
    // A link to one of this artifact's own files comes back: the frame opens it.
    if (data.kind === "link.go" && typeof data.href === "string") window.location.assign(data.href);
    if (data.kind === "anchor.show") show(data.anchor, data.view > 0 && data.view < 1 ? data.view : 1);
    if (data.kind === "anchor.pick") send(data.kind, { id: data.id, anchor: pick(data.at) });
    if (data.kind === "anchor.locate" && Array.isArray(data.anchors)) {
      const marked = data.anchors.length ? marks() : new Map();
      const { scrollTop, scrollHeight } = scrolling();
      send(data.kind, {
        id: data.id,
        rects: data.anchors.map((a) => rect(find(a, marked))),
        scrollTop,
        scrollHeight,
      });
    }
  });

  window.addEventListener("keydown", (e) => {
    const t = e.target;
    if (
      e.defaultPrevented ||
      e.repeat ||
      e.isComposing ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.shiftKey ||
      (e.key !== "c" && e.key !== "C") ||
      t?.isContentEditable ||
      /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? "")
    )
      return;
    e.preventDefault();
    send("anchor.comment");
  });

  // The selected text and its first and last lines, so the viewer can offer Comment beside them. Not
  // while a mouse button is down: a selection still being dragged out isn't finished.
  let scheduled = false;
  let down = 0;
  function layout() {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(() => {
      scheduled = false;
      send("anchor.layout");
      const s = window.getSelection();
      const exact = !down && s?.rangeCount ? s.toString().trim().slice(0, 500) : "";
      const r = exact && s.getRangeAt(0).getClientRects();
      send("anchor.select", r?.length ? { first: box(r[0]), last: box(r[r.length - 1]), exact } : {});
    });
  }
  window.addEventListener("mousedown", () => (down = 1), true);
  window.addEventListener(
    "mouseup",
    () => {
      down = 0;
      layout();
    },
    true,
  );
  doc.addEventListener("selectionchange", layout);
  window.addEventListener("scroll", layout, { capture: true, passive: true });
  window.addEventListener("resize", layout);
  new ResizeObserver(() => {
    held?.();
    layout();
  }).observe(doc.documentElement);
  layout();
})();
