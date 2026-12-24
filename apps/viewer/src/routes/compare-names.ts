import type { Compare, VersionDetail } from "@artifacts/schema";

type Pages = VersionDetail["pages"];
type Frame = { title: string; page: string; w?: number; h?: number };

/** Comparisons name things `page/key` (03). The page's id has no slash in it; a frame's or block's can. */
const split = (name: string) => {
  const at = name.indexOf("/");
  return { page: name.slice(0, at), key: name.slice(at + 1) };
};

/** What people call a frame, and its size, from the version it is in. Its key when neither says. */
export function frameNamed(name: string, ...versions: (Pages | undefined)[]): Frame {
  const { page: pageKey, key } = split(name);
  for (const pages of versions) {
    const page = pages?.find((entry) => entry.key === pageKey);
    if (!page || page.kind === "article") continue;
    const frame = page.frames.find((entry) => entry.key === key);
    if (frame) return { title: frame.title ?? key, page: page.title ?? pageKey, w: frame.w, h: frame.h };
  }
  return { title: key, page: pageKey };
}

export type Row = { id: string; title: string; page: string; word: string; parts: number };

const words = (change: Compare["blocks"]) =>
  [
    ["Changed", change.changed],
    ["Added", change.added],
    ["Removed", change.removed],
  ] as const;

export const frameRows = (change: Compare["blocks"], from?: Pages, to?: Pages): Row[] =>
  words(change).flatMap(([word, names]) =>
    names.map((name) => {
      const { title, page } = frameNamed(name, to, from);
      return { id: `${word}/${name}`, title, page, word, parts: 1 };
    }),
  );

/**
 * An article's changes by section: a paragraph has only a key, so it counts towards the heading over it.
 * Words above the first heading, and wiki blocks, whose ids name no heading, count towards the page.
 */
export function sectionRows(change: Compare["blocks"], from?: Pages, to?: Pages): Row[] {
  const rows = new Map<string, Row>();
  for (const [word, names] of words(change))
    for (const name of names) {
      const { page: pageKey, key } = split(name);
      const section = key.split("/")[0] as string;
      const versions = [to, from].flatMap((pages) => pages?.find((entry) => entry.key === pageKey) ?? []);
      const heading = versions
        .flatMap((entry) => (entry.kind === "article" ? (entry.outline ?? []) : []))
        .find((part) => part.id === section)?.title;
      const page = versions[0]?.title ?? pageKey;
      const title = heading ?? page;
      const id = `${word}/${pageKey}/${title}`;
      const row = rows.get(id);
      if (row) row.parts += 1;
      else rows.set(id, { id, title, page, word, parts: 1 });
    }
  return [...rows.values()];
}
