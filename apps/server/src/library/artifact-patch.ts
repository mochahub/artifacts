import { ArtifactTypeSchema, Properties, Slug, Visibility } from "@artifacts/schema";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { toProject } from "../auth/access.ts";
import { can } from "../auth/can.ts";
import { isUniqueViolation } from "../db/index.ts";
import { lockArtifact } from "../db/locks.ts";
import { artifacts, projects, tombstones } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { artifactParam } from "../http/resources.ts";
import { type Routes, requireCan } from "../http/routes.ts";
import { lockSpace, spaceFolders } from "./folders.ts";

const EditArtifact = z.strictObject({
  visibility: Visibility.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  type: ArtifactTypeSchema.nullable().optional(),
  folderId: z.uuid().nullable().optional(),
  project: Slug.optional(),
  properties: Properties.optional(),
});

export function artifactPatchRoutes(routes: Routes, deps: Deps) {
  const { db, clock } = deps;
  const load = artifactParam(deps);
  routes.patch("/api/artifacts/:id", { action: "artifact.publish", inHandler: true }, async (c) => {
    const caller = c.var.caller;
    const resource = await load(c);
    const { row, project: source } = resource;
    requireCan(caller, "artifact.read", resource);
    const { project, folderId, visibility, ...edit } = await parseBody(c, EditArtifact);
    const editsItem = project !== undefined || folderId !== undefined || Object.keys(edit).length > 0;
    if (!editsItem || visibility !== undefined) requireCan(caller, "artifact.manage", resource);
    if (row.archivedAt) throw new ApiError("read_only", "This artifact is archived, so it's read-only.");
    if (editsItem) requireCan(caller, "artifact.publish", resource);
    if (!editsItem && visibility === undefined) return c.json({ visibility: row.visibility });
    const moving = project !== undefined && project !== source.slug;
    const target = moving
      ? (
          await db
            .select()
            .from(projects)
            .where(and(eq(projects.orgId, row.orgId), eq(projects.slug, project)))
        )[0]
      : source;
    if (!target) throw new ApiError("not_found", "Not found.");
    if (moving) {
      const [from, to] = await Promise.all([toProject(deps, source), toProject(deps, target)]);
      if (!can(caller, "project.publish", from) || !can(caller, "project.publish", to)) {
        throw new ApiError("forbidden", "You need permission to publish in both spaces.");
      }
      // Moving out lifts the restriction as surely as a link does, so it's the same people's to do (04).
      if (from.restricted && !can(caller, "artifact.share_outside", resource)) {
        throw new ApiError("forbidden", "Only managers of this space can move work out of it.");
      }
    }
    const [updated] = await db
      .transaction(async (tx) => {
        await lockArtifact(tx, row.id, "content");
        for (const id of [...new Set([source.id, target.id])].sort()) await lockSpace(tx, id);
        const [current] = await tx.select().from(artifacts).where(eq(artifacts.id, row.id)).for("update");
        if (current?.archivedAt)
          throw new ApiError("read_only", "This artifact is archived, so it's read-only.");
        if (!current || current.deletedAt) throw new ApiError("not_found", "Not found.");
        if (current.projectId !== source.id) throw new ApiError("conflict", "This item has already moved.");
        if (moving) {
          const [occupied] = await tx
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(and(eq(artifacts.projectId, target.id), eq(artifacts.slug, row.slug)));
          if (occupied)
            throw new ApiError("conflict", "That address is already used in the destination space.");
          // For a move tombstone, title stores the stable artifact ID, including across further moves.
          await tx.insert(tombstones).values({
            id: Bun.randomUUIDv7(),
            orgId: row.orgId,
            kind: "artifact_move",
            projectSlug: source.slug,
            slug: row.slug,
            title: row.id,
            purgedAt: clock.now(),
          });
        }
        if (folderId && !(await spaceFolders(tx, target.id)).some((folder) => folder.id === folderId)) {
          throw new ApiError("invalid", "Choose a folder in the destination space.");
        }
        return tx
          .update(artifacts)
          .set({
            ...edit,
            visibility,
            projectId: target.id,
            folderId: folderId === undefined && moving ? null : folderId,
            updatedAt: editsItem ? clock.now() : undefined,
          })
          .where(eq(artifacts.id, row.id))
          .returning();
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error))
          throw new ApiError("conflict", "That address is already used in the destination space.");
        throw error;
      });
    if (!editsItem) return c.json({ visibility: updated?.visibility ?? row.visibility });
    return c.json({
      id: row.id,
      slug: row.slug,
      project: target.slug,
      title: updated?.title,
      type: updated?.type,
      properties: updated?.properties,
      folderId: updated?.folderId,
      visibility: updated?.visibility,
    });
  });
}
