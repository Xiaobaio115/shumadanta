import { expect, type Page, type Route } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { defaultRecipe, clone } from "../../src/domain/recipe";
import type {
  Photo,
  Revision,
  Job,
  ExportBatch,
  Artifact,
} from "../../src/api/types";

// Test-only HTTP fixtures. No mock processing or sample user history is shipped in src/.
export async function mockBackend(page: Page, empty = false) {
  const now = "2026-11-25T08:00:00Z";
  const source = await readFile("tests/browser/fixtures/portrait.png");
  const edited = await readFile("tests/browser/fixtures/portrait-preview.png");
  const projects = empty
    ? []
    : [{ id: "project", name: "光线练习", createdAt: now }];
  const histories: Record<string, Revision[]> = {};
  const photos: Record<string, Photo> = {};
  const jobs: Record<string, Job> = {};
  const batches: Record<string, ExportBatch> = {};
  const writes: { path: string; body: any; headers: Record<string, string> }[] =
    [];
  let counter = 0;
  let conflictNextSave = false;
  function addPhoto(id: string) {
    const recipe = defaultRecipe();
    recipe.source = {
      photoId: id,
      originalSha256: "0".repeat(64),
      orientation: 1,
    };
    const revision: Revision = {
      id: `${id}-r0`,
      photoId: id,
      parentId: null,
      seq: 0,
      recipeVersion: 2,
      recipe,
      recipeHash: "",
      label: "原始照片",
      createdAt: now,
    };
    histories[id] = [revision];
    photos[id] = {
      id,
      photoId: id,
      projectId: "project",
      displayName: id === "p1" ? "人像练习.png" : "光影练习.png",
      importState: "READY",
      format: "PNG",
      isRaw: false,
      width: 342,
      height: 512,
      orientation: 1,
      metadata: {},
      currentRevisionId: revision.id,
      currentRevision: revision,
      version: 1,
      organization: { favorite: false, rating: 0, version: 0 },
      thumbnailArtifactId: `thumb-${id}`,
      previewQuality: "EXACT",
      previewArtifactId: `proxy-${id}`,
      processingState: "READY",
      createdAt: now,
    };
    return photos[id]!;
  }
  if (!empty) {
    addPhoto("p1");
    addPhoto("p2");
  }
  function artifact(id: string, role = "PREVIEW"): Artifact {
    return {
      id,
      role,
      mime: "image/png",
      width: 342,
      height: 512,
      size: edited.length,
      sha256: "1".repeat(64),
      url: `/api/v1/artifacts/${id}/content`,
    };
  }
  function job(
    type: Job["type"],
    photoId: string,
    revisionId: string | null,
    request: Record<string, unknown> = {},
  ) {
    const id = `job-${++counter}`;
    const value: Job = {
      id,
      type,
      photoId,
      revisionId,
      state: "SUCCEEDED",
      progress: 1,
      stage: "complete",
      request,
      artifacts:
        type === "INGEST"
          ? []
          : [
              artifact(
                `${type === "EXPORT" ? "export" : "edit"}-${id}`,
                type === "EXPORT" ? "EXPORT" : "PREVIEW",
              ),
            ],
      createdAt: now,
      updatedAt: now,
    };
    jobs[id] = value;
    return value;
  }
  async function ok(route: Route, data: unknown, status = 200) {
    await route.fulfill({ status, json: { data, requestId: "fixture" } });
  }
  async function fail(
    route: Route,
    code: string,
    message: string,
    status = 409,
  ) {
    await route.fulfill({
      status,
      json: {
        error: { code, message, retryable: false },
        requestId: "fixture",
      },
    });
  }
  await page.context().route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url()),
      path = url.pathname.replace("/api/v1", "");
    const method = req.method();
    let body: any = null;
    if (req.headers()["content-type"]?.includes("application/json"))
      body = req.postDataJSON();
    if (method !== "GET") {
      writes.push({ path, body, headers: req.headers() });
      if (req.headers()["x-studio-nonce"] !== "fixture-nonce")
        return fail(route, "NONCE_REQUIRED", "缺少nonce", 403);
    }
    if (method === "GET" && /^\/photos\/[^/]+\/face-detections$/.test(path)) return ok(route, null);
    if (path === "/system/bootstrap")
      return ok(route, { nonce: "fixture-nonce", apiVersion: "v1" });
    if (path === "/system/health")
      return ok(route, {
        status: "UP",
        workerConfigured: true,
        workerOnline: true,
        databaseVersion: 2,
      });
    if (path === "/system/capabilities")
      return ok(route, { tools: [], worker: {} });
    if (path === "/projects") {
      if (method === "POST") {
        const project = { id: "project", name: body.name, createdAt: now };
        projects.push(project);
        return ok(route, project, 201);
      }
      return ok(route, { items: projects });
    }
    if (path === "/projects/project/imports") {
      const photo = addPhoto("p1");
      const ingest = job("INGEST", photo.id, photo.currentRevisionId);
      return ok(
        route,
        {
          importGroupId: "import-1",
          photoIds: [photo.id],
          ingestJobIds: [ingest.id],
          rejected: [],
        },
        202,
      );
    }
    if (path === "/projects/project/photos") {
      let items = Object.values(photos);
      if (url.searchParams.get("favorite") === "true")
        items = items.filter((p) => p.organization.favorite);
      if (url.searchParams.get("format"))
        items = items.filter(
          (p) => p.format === url.searchParams.get("format"),
        );
      if (url.searchParams.get("q"))
        items = items.filter((p) =>
          p.displayName.includes(url.searchParams.get("q")!),
        );
      return ok(route, { items, nextCursor: null });
    }
    const match = path.match(/^\/photos\/([^/]+)(?:\/(.+))?$/);
    if (match) {
      const photo = photos[match[1]!];
      if (!photo) return fail(route, "NOT_FOUND", "照片不存在", 404);
      const action = match[2];
      if (!action) return ok(route, photo);
      if (action === "organization") {
        expect(req.headers()["if-match"]).toBe(
          `"${photo.organization.version}"`,
        );
        Object.assign(photo.organization, body, {
          version: photo.organization.version + 1,
        });
        return ok(route, photo.organization);
      }
      if (action === "revisions") {
        if (method === "GET") return ok(route, { items: histories[photo.id] });
        if (conflictNextSave) {
          conflictNextSave = false;
          return fail(route, "VERSION_CONFLICT", "正式版本已更新");
        }
        expect(req.headers()["if-match"]).toBe(`"${photo.version}"`);
        const revision: Revision = {
          id: `${photo.id}-r${++counter}`,
          photoId: photo.id,
          parentId: body.parentId,
          seq: histories[photo.id]!.length,
          recipeVersion: 2,
          recipe: body.recipe,
          recipeHash: "",
          label: body.label,
          createdAt: now,
        };
        histories[photo.id]!.push(revision);
        photo.currentRevision = revision;
        photo.currentRevisionId = revision.id;
        photo.version++;
        photo.previewArtifactId = null;
        return ok(route, { photo, revision }, 201);
      }
      if (action === "current-revision") {
        expect(req.headers()["if-match"]).toBe(`"${photo.version}"`);
        photo.currentRevision = histories[photo.id]!.find(
          (r) => r.id === body.revisionId,
        )!;
        photo.currentRevisionId = body.revisionId;
        photo.version++;
        photo.previewArtifactId = null;
        return ok(route, { photo });
      }
      if (action === "draft-previews" || action === "previews") {
        const revisionId = body.basisRevisionId ?? body.revisionId;
        const renderKey = `render-${++counter}`;
        const task = job("PREVIEW", photo.id, revisionId, {
          ...body,
          renderKey,
        });
        if (
          !body.basisRevisionId &&
          histories[photo.id]!.find((r) => r.id === revisionId)?.seq === 0
        )
          task.artifacts = [artifact(`proxy-${photo.id}`)];
        return ok(
          route,
          {
            previewQuality: body.previewQuality ?? "EXACT",
            jobId: task.id,
            revisionId,
            renderKey,
            ...(body.draftHash ? { draftHash: body.draftHash } : {}),
          },
          202,
        );
      }
    }
    if (path === "/export-batches" && method === "POST") {
      const id = `batch-${++counter}`;
      const batch: ExportBatch = {
        id,
        projectId: body.projectId,
        options: body.options,
        createdAt: now,
        items: body.items.map((item: any, i: number) => {
          const task = job("EXPORT", item.photoId, item.revisionId, {
            batchId: id,
          });
          return {
            id: `item-${i}`,
            photoId: item.photoId,
            revisionId: item.revisionId,
            jobId: task.id,
            outputName: "photo.png",
            state: task.state,
            artifacts: task.artifacts,
          };
        }),
      };
      batches[id] = batch;
      return ok(route, batch, 202);
    }
    if (path.startsWith("/export-batches/"))
      return ok(route, batches[path.split("/")[2]!]);
    if (path.startsWith("/jobs/")) {
      const task = jobs[path.split("/")[2]!]!;
      if (!task) return fail(route, "NOT_FOUND", "任务不存在", 404);
      if (path.endsWith("/cancel")) {
        task.state = "CANCELLED";
        return ok(route, task);
      }
      if (path.endsWith("/retry")) {
        const retried = job(
          task.type,
          task.photoId,
          task.revisionId,
          task.request,
        );
        return ok(route, retried, 202);
      }
      return ok(route, task);
    }
    if (path.startsWith("/artifacts/"))
      return route.fulfill({
        contentType: "image/png",
        body:
          path.includes("/edit-") || path.includes("/export-")
            ? edited
            : source,
        headers: path.includes("/export-")
          ? { "Content-Disposition": 'attachment; filename="photo.png"' }
          : {},
      });
    throw new Error(`Unmocked API: ${method} ${path}`);
  });
  return {
    projects,
    photos,
    histories,
    jobs,
    batches,
    writes,
    conflictOnNextSave() {
      conflictNextSave = true;
    },
  };
}
