import type { Page, Route } from "@playwright/test";
import type { CullingRun } from "../../src/api/culling";
import type { Job } from "../../src/api/types";
import { cullingRun } from "../culling.fixture";
import { mockBackend } from "./backend.fixture";
// HTTP fixtures exercise UI state transitions only, never the CPU grouping algorithm.
export async function mockCulling(page: Page, count = 2) {
  const backend = await mockBackend(page);
  for (let index = 3; index <= count; index++) {
    const id = "p" + index,
      photo = structuredClone(backend.photos.p2!);
    photo.id = photo.photoId = id;
    photo.displayName = "练习 " + index + ".png";
    photo.thumbnailArtifactId = "thumb-" + id;
    photo.previewArtifactId = "proxy-" + id;
    backend.photos[id] = photo;
  }
  const runs: Record<string, CullingRun> = {},
    reads: Record<string, number> = {};
  const controls = {
    hold: false,
    failIds: new Set<string>(),
    conflict: false,
    offline: false,
    unavailable: false,
  };
  const writes: { path: string; body: any; headers: Record<string, string> }[] =
    [];
  function summarize(run: CullingRun) {
    run.completed = run.items.filter(
      (item) => item.jobState === "SUCCEEDED",
    ).length;
    run.failed = run.items.filter((item) => item.jobState === "FAILED").length;
    run.cancelled = run.items.filter(
      (item) => item.jobState === "CANCELLED",
    ).length;
    const terminal = run.items.every((item) =>
      ["SUCCEEDED", "FAILED", "CANCELLED"].includes(item.jobState),
    );
    run.state = !terminal
      ? "RUNNING"
      : run.completed === run.total
        ? "SUCCEEDED"
        : run.completed
          ? "PARTIAL"
          : run.failed
            ? "FAILED"
            : "CANCELLED";
    const successful = run.items.filter(
      (item) => item.jobState === "SUCCEEDED",
    );
    run.groups =
      terminal && successful.length
        ? [
            {
              id: "exact-" + run.id,
              kind: "EXACT",
              photoIds: successful.map((item) => item.photoId),
              recommendedPhotoId: successful[0]!.photoId,
            },
          ]
        : [];
    run.items.forEach((item) => {
      const job = backend.jobs[item.jobId];
      if (job) {
        job.state = item.jobState;
        job.progress = item.progress;
        job.stage = item.stage;
        job.errorCode = item.errorCode ?? undefined;
      }
    });
  }
  function finish(run: CullingRun) {
    run.items
      .filter((item) =>
        ["QUEUED", "RUNNING", "RETRY_WAIT"].includes(item.jobState),
      )
      .forEach((item) => {
        item.jobState = controls.failIds.has(item.photoId)
          ? "FAILED"
          : "SUCCEEDED";
        item.progress = 1;
        item.stage = "ANALYSIS_READY";
        item.errorCode = item.jobState === "FAILED" ? "INPUT_MISSING" : null;
        item.analysis =
          item.jobState === "FAILED"
            ? null
            : cullingRun([item.photoId]).items[0]!.analysis;
      });
    summarize(run);
  }
  function register(run: CullingRun) {
    runs[run.id] = run;
    for (const item of run.items)
      backend.jobs[item.jobId] = {
        id: item.jobId,
        type: "ANALYZE",
        photoId: item.photoId,
        revisionId: null,
        state: item.jobState,
        progress: item.progress,
        stage: item.stage,
        request: { analysisVersion: "cpu-cull-v1" },
        artifacts: [],
        createdAt: run.createdAt,
        updatedAt: run.createdAt,
      } satisfies Job;
    return run;
  }
  const ok = (route: Route, data: unknown, status = 200) =>
    route.fulfill({ status, json: { data, requestId: "culling-fixture" } });
  const fail = (route: Route, code: string, message: string, status = 409) =>
    route.fulfill({
      status,
      json: { error: { code, message }, requestId: "culling-fixture" },
    });
  await page.context().route("**/api/v1/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname.replace("/api/v1", ""),
      method = req.method();
    const jobId = path.startsWith("/jobs/") ? path.split("/")[2]! : "";
    const jobRun = Object.values(runs).find((run) =>
      run.items.some((item) => item.jobId === jobId),
    );
    if (!path.includes("culling-runs") && !jobRun) return route.fallback();
    const body = req.postData() ? req.postDataJSON() : null;
    if (method !== "GET") {
      writes.push({ path, body, headers: req.headers() });
      if (req.headers()["x-studio-nonce"] !== "fixture-nonce")
        return fail(route, "NONCE_REQUIRED", "缺少nonce", 403);
    }
    if (controls.offline && method === "GET" && path.includes("culling-runs"))
      return fail(route, "OFFLINE", "本机服务暂时断开", 503);
    if (path === "/projects/project/culling-runs") {
      if (method === "GET")
        return ok(route, { items: Object.values(runs).reverse() });
      if (controls.unavailable)
        return fail(
          route,
          "CAPABILITY_UNAVAILABLE",
          "当前引擎不支持辅助选片，请更新并启动本机引擎。",
          503,
        );
      const run = cullingRun(body.photoIds);
      run.id = "cull-" + (Object.keys(runs).length + 1);
      run.createdAt = new Date(
        Date.parse(run.createdAt) + Object.keys(runs).length * 1000,
      ).toISOString();
      run.items.forEach((item) => {
        item.displayName = backend.photos[item.photoId]!.displayName;
        item.jobId = run.id + "-" + item.photoId;
        item.jobState = "RUNNING";
        item.progress = 0.25;
        item.stage = "DECODE";
        item.analysis = null;
      });
      summarize(run);
      register(run);
      reads[run.id] = 0;
      return ok(route, run, 201);
    }
    if (jobRun) {
      const item = jobRun.items.find((item) => item.jobId === jobId)!;
      if (path.endsWith("/retry")) {
        item.jobId = jobId + "-retry";
        item.jobState = "QUEUED";
        item.progress = 0;
        item.stage = "QUEUED";
        item.errorCode = null;
        controls.failIds.delete(item.photoId);
        reads[jobRun.id] = 0;
        summarize(jobRun);
        register(jobRun);
        return ok(route, backend.jobs[item.jobId], 202);
      }
      if (path.endsWith("/cancel")) {
        item.jobState = "CANCELLED";
        summarize(jobRun);
      }
      return ok(route, backend.jobs[item.jobId]);
    }
    const id = path.split("/")[2]!,
      run = runs[id];
    if (!run) return fail(route, "NOT_FOUND", "未找到分析", 404);
    if (method === "PATCH") {
      if (controls.conflict) {
        controls.conflict = false;
        run.items[0]!.decision = "SKIP";
        run.version++;
      }
      if (body.expectedVersion !== run.version)
        return fail(route, "CONFLICT", "选片版本已更新");
      for (const change of body.items)
        run.items.find((item) => item.photoId === change.photoId)!.decision =
          change.decision;
      run.version++;
      return ok(route, run);
    }
    reads[id] = (reads[id] ?? 0) + 1;
    if (run.state === "RUNNING" && !controls.hold && reads[id]! >= 2)
      finish(run);
    return ok(route, run);
  });
  return {
    ...backend,
    editorWrites: backend.writes,
    runs,
    writes,
    controls,
    register,
    finish,
  };
}
