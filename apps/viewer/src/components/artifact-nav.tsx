import type { Artifact } from "@artifacts/schema";
import { ChevronRight, House } from "lucide-preact";
import { projectHref } from "../paths.ts";
import "./artifact-nav.css";

export function ArtifactNav({
  artifact,
  variant = "float",
}: {
  artifact: Artifact;
  variant?: "bar" | "float";
}) {
  const space = artifact.projectName ?? artifact.project;
  const href = projectHref(artifact.project);

  return (
    <nav class={`artifact-nav artifact-nav--${variant}`} aria-label="Artifact navigation">
      <a class="artifact-crumb artifact-home" href="/">
        <House aria-hidden="true" />
        <span>Home</span>
      </a>
      <ChevronRight class="artifact-sep" aria-hidden="true" />
      <a class="artifact-crumb artifact-space" href={href} title={space}>
        {space}
      </a>
    </nav>
  );
}
