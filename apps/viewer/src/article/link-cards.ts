import { downloadHref } from "../live/links.ts";

/** A link to a stored file saves it, as the same link does on a free-form page. */
export function markDownloads(body: HTMLElement) {
  for (const link of body.querySelectorAll<HTMLAnchorElement>('a[href^="/api/artifacts/"]')) {
    const save = downloadHref(link.getAttribute("href") ?? "");
    if (save) link.setAttribute("href", save);
  }
}

/** Summarize a URL already in an article. The file and its server are never queried. */
export function linkCardInfo(href: string, label: string) {
  if (!/^https?:\/\//i.test(href)) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const segment = url.pathname.split("/").filter(Boolean).at(-1);
  let file = segment ?? url.hostname;
  try {
    file = decodeURIComponent(file);
  } catch {
    // A malformed percent escape can still be part of a usable URL.
  }
  const size = label.match(/\b\d+(?:[.,]\d+)?\s*(?:bytes?|[kmgt]i?b|b)\b/i)?.[0];
  const drive = /^\/(?:index\.php\/)?s\/|^\/remote\.php\//.test(url.pathname);
  return { host: url.host, file, size, drive };
}

export function markLinkCards(body: HTMLElement) {
  for (const paragraph of body.querySelectorAll("p")) {
    const link = paragraph.firstElementChild;
    if (
      !(link instanceof HTMLAnchorElement) ||
      paragraph.children.length !== 1 ||
      [...paragraph.childNodes].some((node) => node !== link && node.textContent?.trim())
    )
      continue;
    const info = linkCardInfo(link.getAttribute("href") ?? "", link.textContent ?? "");
    if (!info) continue;
    link.classList.add("article-link-card");
    if (info.drive) link.classList.add("article-drive-link");
    link.dataset.file = info.file;
    link.dataset.source = info.size ? `${info.host}, ${info.size}` : info.host;
    link.setAttribute("aria-label", `${info.file}, ${link.dataset.source}`);
    // Keep the original text and its offsets for article selection and comment anchors.
    const original = document.createElement("span");
    original.className = "article-link-text";
    original.append(...link.childNodes);
    link.append(original);
  }
}
