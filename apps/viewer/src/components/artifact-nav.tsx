import type { Artifact } from "@artifacts/schema";
import { ArrowLeft } from "lucide-preact";
import { artifactHref, projectHref } from "../paths.ts";
import { useDesktop } from "./desktop.ts";
import "./artifact-nav.css";

export function ArtifactNav({ artifact }: { artifact: Artifact }) {
  const desktop = useDesktop();
  const space = artifact.projectName ?? artifact.project;
  const href = projectHref(artifact.project);

  return (
    <nav class={desktop ? "artifact-nav breadcrumbs" : "artifact-nav"} aria-label="Artifact navigation">
      <a class="artifact-back" href={href} aria-label={`Back to ${space}`} title={`Back to ${space}`}>
        <ArrowLeft />
      </a>
      {desktop && (
        <>
          <a href="/">Home</a>
          <span aria-hidden="true">/</span>
          <a href={href} title={space}>
            {space}
          </a>
          <span aria-hidden="true">/</span>
          <a href={artifactHref(artifact)} title={artifact.title}>
            {artifact.title}
          </a>
        </>
      )}
    </nav>
  );
}
