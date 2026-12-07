(() => {
  const parent = window.parent;
  if (parent === window) return;

  const doc = document;
  const all = (s) => doc.querySelectorAll(s);
  const send = (kind, body) => parent.postMessage({ artifacts: 1, kind, ...body }, "*");
  const clamp = (n) => Math.min(1, Math.max(0, n));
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
      if (!el?.getClientRects().length) return null;
      const { left, top, width, height } = el.getBoundingClientRect();
      return { left, top, width, height };
    } catch {
      return null;
    }
  }

  window.addEventListener("message", ({ source, data }) => {
    if (source !== parent || data?.artifacts !== 1) return;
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

  let scheduled = false;
  function layout() {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(() => {
      scheduled = false;
      send("anchor.layout");
    });
  }
  window.addEventListener("scroll", layout, { capture: true, passive: true });
  window.addEventListener("resize", layout);
  new ResizeObserver(layout).observe(doc.documentElement);
  layout();
})();
