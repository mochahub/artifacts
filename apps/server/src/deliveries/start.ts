import { RESERVED_SLUGS, StartRequest } from "@artifacts/schema";
import { wikiSlug } from "@artifacts/schema/wiki";
import { and, eq } from "drizzle-orm";
import { toProject } from "../auth/access.ts";
import { artifacts, deliveries, projects } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { type Routes, requireCan } from "../http/routes.ts";
import { notFound } from "./connectors.ts";
import { online, ownMachines } from "./service.ts";

export function startRoutes(routes: Routes, deps: Deps) {
  const { db, clock } = deps;
  routes.post("/api/start", { action: "account.read" }, async (c) => {
    const { org, caller } = c.var;
    // Starting an agent on a machine is the person's own act, never a token's.
    if (caller.kind !== "person") throw new ApiError("forbidden", "Sign in to start work on a machine.");
    const body = await parseBody(c, StartRequest);
    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.orgId, org.id), eq(projects.slug, body.project)));
    if (!project) throw notFound();
    requireCan(caller, "project.publish", await toProject(deps, project));
    const now = clock.now();
    const machines = await ownMachines(db, org.id, caller.person.id);
    const chosen = machines.find((m) => m.id === body.connectorId && online(m, now));
    if (!chosen?.projects.some(({ id }) => id === body.t3ProjectId)) throw notFound();

    const title = Array.from(body.prompt.split(/\r?\n/, 1)[0] ?? body.prompt)
      .slice(0, 120)
      .join("")
      .trim();
    const firstWords = body.prompt.split(/\s+/, 7).join(" ");
    const root = wikiSlug(firstWords);
    const base = root && !RESERVED_SLUGS.has(root) ? root : "draft";
    const draft = await db.transaction(async (tx) => {
      for (let n = 1; ; n++) {
        const suffix = n === 1 ? "" : `-${n}`;
        const slug = `${base.slice(0, 40 - suffix.length).replace(/-+$/, "")}${suffix}`;
        const [row] = await tx
          .insert(artifacts)
          .values({
            id: Bun.randomUUIDv7(),
            orgId: org.id,
            projectId: project.id,
            publisherId: caller.person.id,
            visibility: org.settings.defaultVisibility,
            slug,
            title,
            type: body.type,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: [artifacts.projectId, artifacts.slug] })
          .returning();
        if (!row) continue;
        await tx.insert(deliveries).values({
          id: Bun.randomUUIDv7(),
          orgId: org.id,
          artifactId: row.id,
          kind: "start",
          status: "pending",
          connectorId: chosen.id,
          requestedBy: caller.person.id,
          readyAt: now,
          createdAt: now,
          updatedAt: now,
          payload: { prompt: body.prompt, type: body.type, t3ProjectId: body.t3ProjectId },
        });
        return row;
      }
    });
    const path = `${project.slug}/${draft.slug}`;
    return c.json({
      id: draft.id,
      project: project.slug,
      slug: draft.slug,
      title,
      type: body.type,
      latestVersion: 0,
      path,
      url: `${deps.env.publicUrl}/${path}`,
    });
  });
}
