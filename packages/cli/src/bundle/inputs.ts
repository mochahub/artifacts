import { realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { helperDir } from "../bun.ts";

/** What `bun build --metafile` says went into a build: paths are from the folder it ran in, links resolved. */
export type BuildMeta = {
  inputs: Record<string, { imports: { path: string; original?: string }[] }>;
};

/**
 * A file of an installed package: in a `node_modules` on the way up from the artifact, as an import finds it.
 * Not what else gets kept there under a dot, such as `.cache`; `.pnpm` and `.bun` hold a `node_modules` of their own.
 */
function inPackage(path: string, root: string) {
  for (let dir = root; ; dir = dirname(dir)) {
    if (path.startsWith(join(dir, "node_modules") + sep)) {
      const inside = path.split(`${sep}node_modules${sep}`).at(-1) as string;
      return !inside.split(sep).some((part) => part.startsWith("."));
    }
    if (dir === dirname(dir)) return false;
  }
}

/**
 * The first file a build took from outside the artifact's folder, as a message, or null. What a build takes in gets
 * published, and the import that names it may be someone else's (05).
 */
export function outsideInput(root: string, meta: BuildMeta): string | null {
  const from = realpathSync(helperDir());
  const realRoot = realpathSync(root);
  const outside = (input: string) => {
    // Bun's own stand-ins for Node's modules, and data written in the import itself.
    if (/^(node|dataurl):/.test(input)) return false;
    const path = realpathSync(resolve(from, input));
    return !path.startsWith(realRoot + sep) && !inPackage(path, realRoot);
  };
  const found = Object.keys(meta.inputs).find(outside);
  if (found === undefined) return null;
  const fix = "Copy the file in, or publish without it.";
  for (const [importer, { imports }] of Object.entries(meta.inputs)) {
    const entry = imports.find((item) => item.path === found);
    if (!entry || outside(importer)) continue;
    const file = relative(realRoot, resolve(from, importer)).split(sep).join("/");
    return `${file} imports "${entry.original ?? entry.path}", which is outside the folder artifact.json is in. ${fix}`;
  }
  return `The backend is a link to a file outside the folder artifact.json is in. ${fix}`;
}
