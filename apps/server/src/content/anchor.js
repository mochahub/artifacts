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

  function locate(anchor, marked) {
    if (anchor?.type !== "dom" || typeof anchor.path !== "string") return null;
    try {
      let el = marked.get(anchor.path);
      if (!el) {
        const matches = all(anchor.path);
        if (matches.length === 1) el = matches[0];
      }
      return el?.getClientRects().length ? box(el.getBoundingClientRect()) : null;
    } catch {
      return null;
    }
  }

  // Links. A sandboxed frame can't open another site, start a download or change the viewer's address,
  // so a click on a link goes to the viewer, which opens what it names: another page of this artifact,
  // a file, another site. Only once the viewer says it takes them: until then a link is the browser's.
  let takesLinks = false;
  send("link.hello");
  doc.addEventListener("click", (e) => {
    if (!takesLinks || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
      return;
    const a = e.target?.closest?.("a[href]");
    const href = a?.getAttribute("href");
    // An SVG link's href isn't a string, and "#top" or "#" is a jump within this page.
    if (typeof href !== "string" || typeof a.href !== "string" || /^\s*(#|$)/.test(href)) return;
    let url;
    try {
      url = new URL(href, doc.baseURI);
    } catch {
      return;
    }
    if (!/^(https?|mailto):$/.test(url.protocol)) return;
    const here = window.location;
    if (
      url.hash &&
      url.origin === here.origin &&
      url.pathname === here.pathname &&
      url.search === here.search
    )
      return;
    e.preventDefault();
    send("link", { href: url.href });
  });

  window.addEventListener("message", ({ source, data }) => {
    if (source !== parent || data?.artifacts !== 1) return;
    if (data.kind === "link.ready") takesLinks = true;
    // The viewer found nothing of its own at a link to one of this artifact's files: the frame opens it.
    if (data.kind === "link.go" && typeof data.href === "string") window.location.assign(data.href);
    if (data.kind === "anchor.pick") send(data.kind, { id: data.id, anchor: pick(data.at) });
    if (data.kind === "anchor.locate" && Array.isArray(data.anchors)) {
      const marked = new Map();
      if (data.anchors.length) {
        for (const el of all("[data-anchor]")) {
          const id = el.getAttribute("data-anchor");
          if (!marked.has(id)) marked.set(id, el);
        }
      }
      const { scrollTop, scrollHeight } = scrolling();
      send(data.kind, {
        id: data.id,
        rects: data.anchors.map((a) => locate(a, marked)),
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
  new ResizeObserver(layout).observe(doc.documentElement);
  layout();
})();
