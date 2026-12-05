import { basename } from "node:path";
import { ConnectorProject, ConnectorThread } from "@artifacts/schema";
import { z } from "zod";
import { gitRepo } from "../git.ts";
import type { T3Runner } from "./runner.ts";

const ThreadListing = z.array(ConnectorThread.omit({ repo: true }).strip());
export type LocalProject = ConnectorProject & { repo?: string };

export async function inventory(run: T3Runner, paths: string[], warn: (message: string) => void) {
  const projects = new Map<string, LocalProject>();
  const threads = new Map<string, ConnectorThread>();
  for (const path of paths) {
    try {
      const listing = ThreadListing.parse(await run(["thread", "list", "--project", path, "--json"]));
      // The command also accepts paths when a project has no threads to supply its id yet.
      const id = listing[0]?.projectId ?? path;
      const project = ConnectorProject.parse({ id, name: basename(path).slice(0, 200), path });
      const repo = gitRepo(path) ?? undefined;
      projects.set(id, { ...project, repo });
      for (const thread of listing) threads.set(thread.threadId, { ...thread, repo });
    } catch {
      warn(`Could not list the T3 project at ${path}.`);
    }
  }
  return {
    projects: [...projects.values()],
    threads: [...threads.values()]
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, 100),
  };
}
