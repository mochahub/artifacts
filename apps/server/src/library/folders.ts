import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { toProject } from "../auth/access.ts";
import type { Db, Tx } from "../db/index.ts";
import { artifacts, folders, projects } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import { parseBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { isUuid } from "../http/params.ts";
import { projectParam } from "../http/resources.ts";
import type { Routes } from "../http/routes.ts";

const CreateFolder = z.strictObject({
  name: z.string().trim().min(1).max(120),
  parentId: z.uuid().nullable().optional(),
});
const EditFolder = CreateFolder.partial().extend({
  position: z.number().int().min(0).max(2147483647).optional(),
});

export function spaceFolders(db: Tx | Db, projectId: string) {
  return db
    .select({ id: folders.id, name: folders.name, parentId: folders.parentId, position: folders.position })
    .from(folders)
    .where(and(eq(folders.projectId, projectId), isNull(folders.deletedAt)))
    .orderBy(folders.position, folders.name, folders.id);
}

/** Serialize folder edits and assignments even when two people edit different folders. */
export async function lockSpace(tx: Tx, id: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${id}, 7316006))`);
}

export function folderRoutes(routes: Routes, deps: Deps) {
  const { db, clock } = deps;
  const project = projectParam(deps);
  const byFolder = async (c: Parameters<ReturnType<typeof projectParam>>[0]) => {
    const id = c.req.param("id");
    if (!isUuid(id)) throw new ApiError("not_found", "Not found.");
    const [found] = await db
      .select({ project: projects })
      .from(folders)
      .innerJoin(projects, eq(projects.id, folders.projectId))
      .where(and(eq(folders.id, id), eq(folders.orgId, c.var.org.id), isNull(folders.deletedAt)));
    if (!found) throw new ApiError("not_found", "Not found.");
    return toProject(deps, found.project);
  };

  routes.get("/api/projects/:slug/folders", { action: "project.update", resource: project }, async (c) =>
    c.json({ folders: await spaceFolders(db, c.var.resource.id) }),
  );

  routes.post("/api/projects/:slug/folders", { action: "project.update", resource: project }, async (c) => {
    const { name, parentId } = await parseBody(c, CreateFolder);
    const place = c.var.resource;
    const folder = await db.transaction(async (tx) => {
      await lockSpace(tx, place.id);
      if (parentId && !(await spaceFolders(tx, place.id)).some((folder) => folder.id === parentId)) {
        throw new ApiError("invalid", "Choose a parent folder in this space.");
      }
      const [row] = await tx
        .insert(folders)
        .values({
          id: Bun.randomUUIDv7(),
          projectId: place.id,
          orgId: place.row.orgId,
          name,
          parentId,
          createdBy: c.var.caller.person.id,
          updatedAt: clock.now(),
          createdAt: clock.now(),
        })
        .returning();
      return row;
    });
    return c.json({ folder }, 201);
  });

  routes.patch("/api/folders/:id", { action: "project.update", resource: byFolder }, async (c) => {
    const edit = await parseBody(c, EditFolder);
    const projectId = c.var.resource.id;
    const id = c.req.param("id");
    if (!isUuid(id)) throw new ApiError("not_found", "Not found.");
    const folder = await db.transaction(async (tx) => {
      await lockSpace(tx, projectId);
      const rows = new Map((await spaceFolders(tx, projectId)).map((row) => [row.id, row]));
      if (!rows.has(id)) throw new ApiError("not_found", "Not found.");
      let parent = edit.parentId;
      while (parent) {
        if (parent === id) throw new ApiError("invalid", "A folder cannot be inside itself.");
        const ancestor = rows.get(parent);
        if (!ancestor) throw new ApiError("invalid", "Choose a parent folder in this space.");
        parent = ancestor.parentId;
      }
      const [row] = await tx
        .update(folders)
        .set({ ...edit, updatedAt: clock.now() })
        .where(eq(folders.id, id))
        .returning();
      return row;
    });
    return c.json({ folder });
  });

  routes.delete("/api/folders/:id", { action: "project.update", resource: byFolder }, async (c) => {
    const projectId = c.var.resource.id;
    const id = c.req.param("id");
    if (!isUuid(id)) throw new ApiError("not_found", "Not found.");
    await db.transaction(async (tx) => {
      await lockSpace(tx, projectId);
      const rows = await spaceFolders(tx, projectId);
      if (!rows.some((folder) => folder.id === id)) throw new ApiError("not_found", "Not found.");
      const [item] = await tx
        .select({ id: artifacts.id })
        .from(artifacts)
        .where(eq(artifacts.folderId, id))
        .limit(1);
      if (item || rows.some((folder) => folder.parentId === id)) {
        throw new ApiError("conflict", "Move everything out of this folder before deleting it.");
      }
      await tx
        .update(folders)
        .set({ deletedAt: clock.now(), updatedAt: clock.now() })
        .where(eq(folders.id, id));
    });
    return c.json({ ok: true });
  });
}
