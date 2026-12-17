import { expect, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import { clone } from "../../src/domain/recipe";
import type { ExportBatch, Job, JobState } from "../../src/api/types";
export async function trackedExports(
  page: Page,
  states: JobState[] = ["SUCCEEDED", "FAILED", "CANCELLED", "RUNNING"],
) {
  const backend = await mockBackend(page);
  const control = {
    batchOffline: false,
    beforeBatchRead: undefined as (() => Promise<void>) | undefined,
    zipRequests: 0,
    retryRequests: 0,
    cancelRequests: 0,
    batchRequests: 0,
  };
  const batch: ExportBatch = {
    id: "r1-batch",
    projectId: "project",
    options: { format: "PNG" },
    createdAt: "2026-11-25T08:00:00Z",
    items: [],
  };
  const names = [
    "人像练习.png",
    "光影练习.png",
    "窗边人像.png",
    "城市夜景.png",
  ];
  states.forEach((state, index) => {
    const photoId = "p" + (index + 1),
      jobId = "export-" + index;
    backend.photos[photoId] = {
      ...clone(backend.photos.p1!),
      id: photoId,
      photoId,
      displayName: names[index] ?? photoId + ".png",
    };
    const artifacts =
      state === "SUCCEEDED"
        ? [
            {
              id: "export-file-" + index,
              role: "EXPORT",
              mime: "image/png",
              width: 342,
              height: 512,
              size: 100,
              sha256: "1".repeat(64),
              url: "/api/v1/artifacts/export-file-" + index + "/content",
            },
          ]
        : [];
    const job: Job = {
      id: jobId,
      type: "EXPORT",
      photoId,
      revisionId: photoId + "-r0",
      state,
      progress: 0.5,
      stage: "render",
      errorCode: state === "FAILED" ? "JOB_TIMEOUT" : undefined,
      request: { batchId: batch.id },
      artifacts,
      createdAt: batch.createdAt,
      updatedAt: batch.createdAt,
    };
    backend.jobs[jobId] = job;
    batch.items.push({
      id: "item-" + index,
      photoId,
      revisionId: job.revisionId!,
      jobId,
      outputName: "成片-" + index + ".png",
      state,
      artifacts,
    });
  });
  backend.batches[batch.id] = batch;
  await page.addInitScript((id) => {
    if (!localStorage.getItem("r1-exports-seeded")) {
      localStorage.setItem("tart:batchIds", JSON.stringify([id]));
      localStorage.setItem("tart:jobIds", "[]");
      localStorage.setItem("r1-exports-seeded", "yes");
    }
  }, batch.id);
  function sync() {
    batch.items.forEach((item) => {
      const job = backend.jobs[item.jobId]!;
      item.state = job.state;
      item.artifacts = clone(job.artifacts);
    });
  }
  await page.route("**/api/v1/export-batches/r1-batch**", async (route) => {
    if (route.request().url().endsWith("/download")) {
      control.zipRequests++;
      // Tests intercept native anchor clicks; fetching this URL is a regression.
      return route.fulfill({
        status: 500,
        json: { error: { code: "UNEXPECTED_FETCH" } },
      });
    }
    control.batchRequests++;
    await control.beforeBatchRead?.();
    if (control.batchOffline)
      return route.fulfill({
        status: 503,
        json: { error: { code: "OFFLINE", message: "fixture offline" } },
      });
    sync();
    return route.fulfill({ json: { data: batch } });
  });
  await page.route(/\/api\/v1\/jobs\/[^/]+\/(retry|cancel)$/, async (route) => {
    const parts = new URL(route.request().url()).pathname.split("/"),
      id = parts.at(-2)!,
      job = backend.jobs[id]!;
    expect(route.request().headers()["x-studio-nonce"]).toBe("fixture-nonce");
    if (parts.at(-1) === "retry") {
      control.retryRequests++;
      const retried = {
        ...clone(job),
        id: id + "-retry",
        state: "QUEUED" as const,
        progress: 0,
        errorCode: undefined,
        artifacts: [],
      };
      backend.jobs[retried.id] = retried;
      batch.items.find((item) => item.jobId === id)!.jobId = retried.id;
      sync();
      return route.fulfill({ status: 202, json: { data: retried } });
    }
    control.cancelRequests++;
    job.state = "CANCELLED";
    job.artifacts = [];
    sync();
    return route.fulfill({ json: { data: job } });
  });
  function complete(index: number) {
    const item = batch.items[index]!,
      job = backend.jobs[item.jobId]!;
    job.state = "SUCCEEDED";
    job.progress = 1;
    job.errorCode = undefined;
    job.artifacts = [
      {
        id: "export-file-" + index,
        role: "EXPORT",
        mime: "image/png",
        width: 342,
        height: 512,
        size: 100,
        sha256: "1".repeat(64),
        url: "/api/v1/artifacts/export-file-" + index + "/content",
      },
    ];
  }
  return { ...backend, batch, control, complete };
}
