import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Artifact, BACKEND_BUNDLE, Manifest, PageCover, VersionBundle } from "@artifacts/schema";
import { isBrandFont } from "../bundle/left-out.ts";
import type { Input } from "../command.ts";
import { printProblems } from "../lint/problem.ts";
import { CliError, type Output } from "../output.ts";
import { captureCovers } from "../render/render.ts";
import { signedIn } from "../session.ts";
import { namedArtifact, versionNumber } from "../target.ts";
import { sayLeftOut, writeFiles } from "./library.ts";

export async function coverCommand(
  { args: { sub, target }, flags, usage }: Input<"sub" | "target", { server?: string; version?: string }>,
  out: Output,
) {
  if (sub !== "refresh") throw usage();
  const { project, slug } = namedArtifact(target);
  const version = flags.version ? versionNumber(flags.version, "--version") : undefined;
  const client = await signedIn(flags.server);
  const artifact = Artifact.parse(await client.get(`/api/artifacts/by-slug/${project}/${slug}`));
  const bundle = VersionBundle.parse(
    await client.get(
      `/api/library/projects/${project}/${slug}/bundle?version=${version ?? artifact.latestVersion}`,
    ),
  );
  const manifest = Manifest.pick({ pages: true }).parse(bundle.manifest);
  const prototypes = manifest.pages.flatMap((page) =>
    page.kind === "prototype" ? [{ key: page.id, src: page.src }] : [],
  );
  if (!prototypes.length) throw new CliError("This version has no prototype pages.");

  const temporary = mkdtempSync(join(tmpdir(), "artifacts-cover-"));
  try {
    const root = join(temporary, "bundle");
    const renderDir = join(temporary, "renders");
    mkdirSync(root);
    mkdirSync(renderDir);
    const { skipped } = await writeFiles(root, bundle.files, (path) => !isBrandFont(path));
    sayLeftOut(skipped, "A cover that needs one of these is captured without it.", out);
    const left = new Set(skipped.map((file) => file.path));
    const files = bundle.files.filter((file) => !left.has(file.path));
    const backend = files.find((file) => file.path === BACKEND_BUNDLE)?.path;
    const { covers, problems } = captureCovers(
      root,
      renderDir,
      prototypes,
      Object.fromEntries(files.map((file) => [file.path, file.type])),
      out,
      backend,
    );
    printProblems(problems, out);
    if (!Object.keys(covers).length) throw new CliError("No prototype covers were captured.");
    const updated: string[] = [];
    for (const [key, cover] of Object.entries(covers)) {
      PageCover.parse(
        await client.putImage(
          `/api/artifacts/${artifact.id}/v/${bundle.version}/cover/${key}`,
          Bun.file(join(renderDir, `${cover.hash}.webp`)),
        ),
      );
      updated.push(key);
    }
    out.result({ project, slug, version: bundle.version, pages: updated }, () =>
      out.say(`Updated ${updated.length} prototype cover(s) for ${project}/${slug} v${bundle.version}.`),
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
