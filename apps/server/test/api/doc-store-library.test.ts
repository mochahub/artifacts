import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Artifact } from "@artifacts/schema";
import { eq } from "drizzle-orm";
import { artifacts, projects } from "../../src/db/schema.ts";
import { claim, json, OWNER, signIn, startTestServer, type TestServer } from "../helpers.ts";
import { makeAccount, published } from "../publish-helper.ts";

let t: TestServer;
let cookie: string;
let token: string;
let orgId: string;
beforeAll(async () => {
  t = await startTestServer();
  ({ token, orgId } = await claim(t));
  cookie = await signIn(t, OWNER.email, OWNER.password);
});
afterAll(() => t.stop());

const request = (path: string, method = "GET", body?: unknown) => t.api(path, { cookie, method, json: body });
const createFolder = async (project: string, name: string, parentId?: string) => {
  const response = await request(`/api/projects/${project}/folders`, "POST", { name, parentId });
  expect(response.status).toBe(201);
  return (await json<{ folder: { id: string } }>(response)).folder.id;
};

test("folders validate parent and manage access, order edits, and require an empty folder before deletion", async () => {
  const { id } = await published(t, token, { project: "folder-space", slug: "first" });
  await published(t, token, { project: "other-space", slug: "other" });
  const parent = await createFolder("folder-space", "Parent");
  const child = await createFolder("folder-space", "Child", parent);
  const other = await createFolder("other-space", "Other");
  const path = "/api/projects/folder-space/folders";
  const member = await makeAccount(t, orgId, "member");
  expect((await t.api(path, { cookie: member.cookie })).status).toBe(403);
  expect((await request(path, "POST", { name: "Alien", parentId: other })).status).toBe(400);
  const list = await json<{ folders: { id: string }[] }>(await request(path));
  expect(list.folders.map(({ id }) => id)).toEqual([child, parent]);
  expect((await request(`/api/folders/${parent}`, "PATCH", { parentId: child })).status).toBe(400);
  expect((await request(`/api/folders/${child}`, "PATCH", { name: "Renamed", position: 3 })).status).toBe(
    200,
  );
  expect((await request(`/api/folders/${parent}`, "DELETE")).status).toBe(409);
  expect((await request(`/api/artifacts/${id}`, "PATCH", { folderId: child })).status).toBe(200);
  expect((await request(`/api/folders/${child}`, "DELETE")).status).toBe(409);
  expect((await request(`/api/artifacts/${id}`, "PATCH", { folderId: parent })).status).toBe(200);
  expect((await request(`/api/folders/${child}`, "DELETE")).status).toBe(200);
  expect((await request(`/api/folders/${child}`, "PATCH", { name: "Gone" })).status).toBe(404);
});

test("artifact edits validate fields, check permissions and collisions, and resolve moved links", async () => {
  const { id } = await published(t, token, { project: "move-source", slug: "page" });
  await published(t, token, { project: "move-target", slug: "target" });
  await published(t, token, { project: "collision", slug: "page" });
  const path = `/api/artifacts/${id}`;
  const old = "/api/artifacts/by-slug/move-source/page";
  const reader = await makeAccount(t, orgId, "reviewer");
  expect(
    (await t.api(path, { cookie: reader.cookie, method: "PATCH", json: { title: "Denied" } })).status,
  ).toBe(403);
  expect((await request(path, "PATCH", { type: "canvas" })).status).toBe(400);
  expect((await request(path, "PATCH", { properties: { date: "tomorrow" } })).status).toBe(400);
  expect((await request(path, "PATCH", { project: "collision" })).status).toBe(409);
  const wrong = await createFolder("move-source", "Source folder");
  expect((await request(path, "PATCH", { project: "move-target", folderId: wrong })).status).toBe(400);
  const folderId = await createFolder("move-target", "Target folder");
  const properties = { status: "In progress", date: "2026-12-09" };
  expect(
    (
      await request(path, "PATCH", {
        project: "move-target",
        folderId,
        title: "New title",
        type: "docs",
        properties,
      })
    ).status,
  ).toBe(200);
  const redirected = await t.api(old, { cookie, redirect: "manual" });
  expect(redirected.status).toBe(307);
  expect(redirected.headers.get("Location")).toBe("/api/artifacts/by-slug/move-target/page");
  expect(await json<Artifact>(await request(path))).toMatchObject({
    id,
    title: "New title",
    project: "move-target",
    folderId,
    type: "docs",
    properties,
  });
  expect((await request(path, "PATCH", { type: null })).status).toBe(200);
  expect(await json(await request(path, "PATCH", { visibility: "me" }))).toEqual({ visibility: "me" });
  expect((await json<Artifact>(await request(path))).type).toBeNull();
});

test("drafts and saved types appear in the library and Home", async () => {
  const { id } = await published(t, token, { project: "draft-space", slug: "source" });
  expect((await request(`/api/artifacts/${id}`, "PATCH", { type: "data" })).status).toBe(200);
  const [project] = await t.server.db.select().from(projects).where(eq(projects.slug, "draft-space"));
  const [source] = await t.server.db.select().from(artifacts).where(eq(artifacts.id, id));
  if (!source || !project) throw new Error("The fixture did not publish.");
  const draftId = Bun.randomUUIDv7();
  await t.server.db.insert(artifacts).values({
    id: draftId,
    orgId,
    projectId: project.id,
    slug: "draft",
    title: "New document",
    type: "docs",
    publisherId: source.publisherId,
    visibility: "org",
  });
  expect(await json(await request("/api/home?type=docs"))).toMatchObject({
    recent: [{ id: draftId, latestVersion: 0, type: "docs" }],
  });
  expect(await json(await request("/api/projects/draft-space/artifacts?type=data"))).toMatchObject({
    artifacts: [{ id, type: "data" }],
  });
  expect(await json(await request("/api/library/projects/draft-space?type=data"))).toMatchObject({
    cards: [{ slug: "source", type: "data" }],
  });
  expect(await json(await request("/api/library/projects/draft-space?type=sheets"))).toMatchObject({
    cards: [],
  });
  expect(await json(await request(`/api/artifacts/${draftId}`))).toMatchObject({
    latestVersion: 0,
    pages: [],
  });
  expect(await json(await request("/api/search?q=source&type=docs"))).toMatchObject({
    artifacts: [],
    pages: [],
  });
});

test("moving requires publish on the destination even for the item's publisher", async () => {
  const member = await makeAccount(t, orgId, "member");
  const { id } = await published(t, member.token, { project: "member-space", slug: "page" });
  await published(t, token, { project: "restricted-target", slug: "private" });
  expect(
    (await request("/api/projects/restricted-target/access", "PATCH", { restricted: true })).status,
  ).toBe(200);
  const path = `/api/artifacts/${id}`;
  expect(
    (await t.api(path, { cookie: member.cookie, method: "PATCH", json: { project: "restricted-target" } }))
      .status,
  ).toBe(403);
  expect(await json(await request(path))).toMatchObject({ project: "member-space", slug: "page" });
});
