import { plural } from "../format.ts";

export type Changes = {
  version: number;
  /** The version this one is compared with, if any. */
  previous: number | null;
  /** The version itself says something on this page changed. */
  expected: boolean;
  /** Places changed, once the version before is here; "new" when the page wasn't in it, null until then. */
  found: number | "new" | null;
  /** Show changes is on. */
  asked: boolean;
};

/**
 * The line above an article about what changed, or null. The version says up front whether anything did,
 * so the line has its place from the first draw and only its count comes later: the words under it
 * don't move.
 */
export function changeLine({ version, previous, expected, found, asked }: Changes) {
  if (!previous) return asked ? "This is the first version." : null;
  if (!asked && !expected && !(typeof found === "number" && found > 0)) return null;
  if (found === null) return `Changed since v${previous}.`;
  if (found === "new") return `This page is new in v${version}.`;
  if (found === 0) return `Nothing on this page changed since v${previous}.`;
  return `Changed in ${plural(found, "place")} since v${previous}.`;
}
