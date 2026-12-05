import type { Artifact } from "@artifacts/schema";
import { useEffect } from "preact/hooks";
import { useLocation } from "preact-iso";
import { artifactHref } from "../paths.ts";

/** Replace a moved item's URL while keeping the page, version, and comment or frame anchor. */
export function useArtifactAddress(artifact: Artifact | null, project: string, slug: string) {
  const { route, path } = useLocation();
  const old = artifactHref({ project, slug });
  const next = artifact && artifactHref(artifact);
  useEffect(() => {
    if (!next || next === old || (path !== old && !path.startsWith(`${old}/`))) return;
    route(next + path.slice(old.length) + location.search + location.hash, true);
  }, [next, old, path, route]);
}
