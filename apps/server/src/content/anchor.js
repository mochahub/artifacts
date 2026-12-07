(() => {
  const parentWindow = window.parent;
  if (parentWindow === window) return;

  const send = (kind, body) => parentWindow.postMessage({ artifacts: 1, kind, ...body }, "*");
  const clamp = (n) => Math.min(1, Math.max(0, n));
  const scrolling = () => document.scrollingElement ?? document.documentElement;

  function cssPath(element) {
    const parts = [];
    for (let node = element; node && parts.length < 6; node = node.parentElement) {
      if (node.id) {
        const id = `#${CSS.escape(node.id)}`;
        if (document.querySelectorAll(id).length === 1) {
          parts.unshift(id);
          break;
        }
      }
      let index = 1;
      for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (sibling.localName === node.localName) index++;
      }
      parts.unshift(`${CSS.escape(node.localName)}:nth-of-type(${index})`);
    }
    const path = parts.join(" > ");
    const matches = document.querySelectorAll(path);
    return path.length <= 500 && matches.length === 1 && matches[0] === element ? path : null;
  }

  function pick(at) {
    if (!Number.isFinite(at?.x) || !Number.isFinite(at?.y)) return null;
    const hit = document.elementFromPoint(at.x, at.y);
    if (!hit) return null;
    const marked = hit.closest("[data-anchor]");
    const id = marked?.getAttribute("data-anchor");
    const stable = id && id.length <= 500;
    const element = stable ? marked : hit;
    const path = stable ? id : cssPath(element);
    if (!path) return null;
    const box = element.getBoundingClientRect();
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
      let element = marked.get(anchor.path);
      if (!element) {
        const matches = document.querySelectorAll(anchor.path);
        if (matches.length === 1) element = matches[0];
      }
      if (!element?.getClientRects().length) return null;
      const { left, top, width, height } = element.getBoundingClientRect();
      return { left, top, width, height };
    } catch {
      return null;
    }
  }

  window.addEventListener("message", ({ source, data }) => {
    if (source !== parentWindow || data?.artifacts !== 1) return;
    if (data.kind === "anchor.pick") send(data.kind, { id: data.id, anchor: pick(data.at) });
    if (data.kind === "anchor.locate" && Array.isArray(data.anchors)) {
      const marked = new Map();
      if (data.anchors.length) {
        for (const element of document.querySelectorAll("[data-anchor]")) {
          const id = element.getAttribute("data-anchor");
          if (!marked.has(id)) marked.set(id, element);
        }
      }
      const { scrollTop, scrollHeight } = scrolling();
      send(data.kind, {
        id: data.id,
        rects: data.anchors.map((anchor) => locate(anchor, marked)),
        scrollTop,
        scrollHeight,
      });
    }
  });

  const TYPING = new Set(["INPUT", "TEXTAREA", "SELECT"]);
  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.repeat || event.isComposing) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key !== "c" && event.key !== "C") return;
    const target = event.target;
    if (target?.isContentEditable || (target?.tagName && TYPING.has(target.tagName))) return;
    event.preventDefault();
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
  new ResizeObserver(layout).observe(document.documentElement);
  layout();
})();
