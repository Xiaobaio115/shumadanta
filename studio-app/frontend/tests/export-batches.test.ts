import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { api, ApiError } from "../src/api/client";
import {
  requestBatchDownload,
  batchDownloadName,
  batchDownloadUrl,
} from "../src/api/export-download";
import {
  summarizeBatch,
  jobFailureReason,
  batchDownloadError,
} from "../src/domain/export-batches";
import { useTasks } from "../src/stores/tasks";
import { clone } from "../src/domain/recipe";
import type { ExportBatch, Job, JobState, Photo } from "../src/api/types";
const artifact = {
  id: "export-1",
  role: "EXPORT",
  mime: "image/png",
  width: 10,
  height: 10,
  size: 20,
  sha256: "a".repeat(64),
  url: "/api/v1/artifacts/export-1/content",
};
function batch(
  states: JobState[] = ["SUCCEEDED", "FAILED", "CANCELLED", "RUNNING"],
): ExportBatch {
  return {
    id: "batch-1",
    projectId: "project",
    createdAt: "2026-11-25T08:00:00Z",
    options: { format: "PNG" },
    items: states.map((state, i) => ({
      id: "item-" + i,
      photoId: "p" + i,
      revisionId: "r" + i,
      jobId: "job-" + i,
      outputName: "导出-" + i + ".png",
      state,
      artifacts: state === "SUCCEEDED" ? [clone(artifact)] : [],
    })),
  };
}
function job(item = batch().items[0]!, override: Partial<Job> = {}): Job {
  return {
    id: item.jobId,
    type: "EXPORT",
    state: item.state,
    photoId: item.photoId,
    revisionId: item.revisionId,
    progress: 0.5,
    stage: "render",
    request: { batchId: "batch-1" },
    artifacts: clone(item.artifacts),
    createdAt: "2026-11-25T08:00:00Z",
    updatedAt: "2026-11-25T08:00:00Z",
    ...override,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
let pinia: ReturnType<typeof createPinia>, values: Map<string, string>;
beforeEach(() => {
  values = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  pinia = createPinia();
  setActivePinia(pinia);
  vi.spyOn(api, "photo").mockImplementation(
    async (id) => ({ id, displayName: "照片 " + id + ".png" }) as Photo,
  );
});
afterEach(() => {
  disposePinia(pinia);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("batch summary and download contract", () => {
  it("reports all counts and partial progress without enabling an unfinished ZIP", () => {
    const value = batch(),
      result = summarizeBatch(value, { "job-3": job(value.items[3]) });
    expect(result).toMatchObject({
      total: 4,
      succeeded: 1,
      failed: 1,
      cancelled: 1,
      processing: 1,
      finished: 3,
      percent: 88,
      canDownload: false,
    });
  });
  it.each(["FAILED", "CANCELLED"] as JobState[])(
    "permits successful files after a partial %s result",
    (state) => {
      expect(summarizeBatch(batch(["SUCCEEDED", state]))).toMatchObject({
        percent: 100,
        canDownload: true,
        downloadable: 1,
      });
    },
  );
  it.each(
    (
      [[], ["FAILED"], ["CANCELLED"], ["FAILED", "CANCELLED"]] as JobState[][]
    ).map((states) => ({ states })),
  )(
    "does not enable a ZIP without successful outputs: $states",
    ({ states }) => {
      expect(summarizeBatch(batch(states)).canDownload).toBe(false);
    },
  );
  it("requires an actual EXPORT artifact and waits for the batch snapshot to become terminal", () => {
    const value = batch(["SUCCEEDED"]);
    value.items[0]!.artifacts = [{ ...artifact, role: "PREVIEW" }];
    expect(summarizeBatch(value).canDownload).toBe(false);
    value.items[0]!.state = "RUNNING";
    expect(
      summarizeBatch(value, {
        "job-0": job(value.items[0], { state: "SUCCEEDED", progress: 1 }),
      }),
    ).toMatchObject({ percent: 99, canDownload: false });
  });
  it("shows an actionable error without exposing worker diagnostics", () => {
    expect(
      jobFailureReason(
        job(undefined, {
          errorCode: "JOB_TIMEOUT",
          errorDetails: { stack: "secret", path: "C:/private" },
        }),
      ),
    ).toBe("处理超时，请重试。");
    expect(
      jobFailureReason(
        job(undefined, { errorCode: "CUSTOM_ERROR", errorDetails: "private" }),
      ),
    ).toContain("CUSTOM_ERROR");
    expect(jobFailureReason(undefined)).toContain("尚未加载");
  });
  it("starts a native same-origin download without fetching or buffering the archive", () => {
    const anchor = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
    const append = vi.fn(),
      createElement = vi.fn(() => anchor),
      fetch = vi.fn();
    vi.stubGlobal("document", { createElement, body: { append } });
    vi.stubGlobal("fetch", fetch);
    requestBatchDownload("batch-1");
    expect(createElement).toHaveBeenCalledWith("a");
    expect(anchor.href).toBe("/api/v1/export-batches/batch-1/download");
    expect(anchor.download).toBe("digitaltart-export-batch-1.zip");
    expect(append).toHaveBeenCalledWith(anchor);
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(anchor.remove).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
    expect(batchDownloadUrl("a/b")).toContain("a%2Fb");
    expect(batchDownloadName("a/b")).toBe("digitaltart-export-a_b.zip");
  });
  it("removes the temporary anchor if native initiation fails", () => {
    const anchor = {
      href: "",
      download: "",
      click: vi.fn(() => {
        throw new Error("blocked");
      }),
      remove: vi.fn(),
    };
    vi.stubGlobal("document", {
      createElement: () => anchor,
      body: { append: vi.fn() },
    });
    expect(() => requestBatchDownload("batch-1")).toThrow("blocked");
    expect(anchor.remove).toHaveBeenCalledOnce();
  });
  it.each([
    ["BATCH_NOT_READY", "还有照片在处理中"],
    ["NO_SUCCESSFUL_EXPORTS", "没有可下载的成功照片"],
  ])("explains the %s download eligibility condition", (code, text) => {
    expect(batchDownloadError(new ApiError(409, code!, code!))).toContain(text);
  });
  it("explains preflight connection failures without claiming a download completed", () => {
    expect(
      batchDownloadError(new ApiError(0, "OFFLINE", "本机服务未连接")),
    ).toBe("本机服务未连接");
    expect(batchDownloadError(null)).toBe("ZIP 下载失败，请重试。");
  });
});

describe("tracked batch recovery and mutations", () => {
  it("returns only the latest accepted batch snapshot to download preflight", async () => {
    const tasks = useTasks(),
      stale = deferred<ExportBatch>();
    vi.spyOn(api, "batch")
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(batch(["RUNNING"]));
    const oldRead = tasks.refreshBatch("batch-1");
    const fresh = await tasks.refreshBatch("batch-1");
    stale.resolve(batch(["SUCCEEDED"]));
    expect(await oldRead).toBeUndefined();
    expect(fresh?.items[0]?.state).toBe("RUNNING");
    expect(tasks.batches["batch-1"]?.items[0]?.state).toBe("RUNNING");
  });

  it("restores tracked batches even without persisted job IDs and loads names/failure details", async () => {
    const value = batch();
    values.set("tart:batchIds", JSON.stringify([value.id]));
    vi.spyOn(api, "batch").mockResolvedValue(value);
    vi.spyOn(api, "job").mockImplementation(async (id) =>
      job(
        value.items.find((item) => item.jobId === id),
        { errorCode: "JOB_TIMEOUT" },
      ),
    );
    const tasks = useTasks();
    await tasks.poll();
    expect(tasks.batches[value.id]).toEqual(value);
    expect(api.job).toHaveBeenCalledTimes(4);
    expect(tasks.jobs["job-1"]?.errorCode).toBe("JOB_TIMEOUT");
    expect(tasks.photoNames.p1).toBe("照片 p1.png");
    expect(JSON.parse(values.get("tart:jobIds")!)).toHaveLength(4);
  });
  it("restores terminal batches once; a manual refresh rechecks them", async () => {
    const value = batch(["SUCCEEDED"]);
    values.set("tart:batchIds", JSON.stringify([value.id]));
    vi.spyOn(api, "batch").mockResolvedValue(value);
    vi.spyOn(api, "job").mockResolvedValue(job(value.items[0]));
    const tasks = useTasks();
    await tasks.poll();
    await tasks.poll();
    expect(api.batch).toHaveBeenCalledTimes(1);
    await tasks.poll(true);
    expect(api.batch).toHaveBeenCalledTimes(2);
  });
  it("reports batch fetch failures, retains results and recovers on the next poll", async () => {
    const value = batch(["RUNNING"]),
      tasks = useTasks();
    tasks.addBatch(value);
    vi.spyOn(api, "batch")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(batch(["SUCCEEDED"]));
    vi.spyOn(api, "job").mockResolvedValue(job(value.items[0]));
    await tasks.poll();
    expect(tasks.batchErrors[value.id]).toContain("暂时无法更新");
    expect(tasks.batches[value.id]).toEqual(value);
    await tasks.poll();
    expect(tasks.batchErrors[value.id]).toBeUndefined();
    expect(tasks.batches[value.id]?.items[0]?.state).toBe("SUCCEEDED");
  });
  it("does not endlessly poll a missing batch; explicit refresh can recover it", async () => {
    values.set("tart:batchIds", JSON.stringify(["batch-1"]));
    vi.spyOn(api, "batch")
      .mockRejectedValueOnce(new ApiError(404, "NOT_FOUND", "missing"))
      .mockResolvedValue(batch(["SUCCEEDED"]));
    vi.spyOn(api, "job").mockResolvedValue(job());
    const tasks = useTasks();
    await tasks.poll();
    await tasks.poll();
    expect(api.batch).toHaveBeenCalledTimes(1);
    expect(tasks.batchErrors["batch-1"]).toContain("已不可用");
    await tasks.poll(true);
    expect(tasks.batches["batch-1"]).toBeDefined();
  });
  it("adopts a replacement job and prevents a stale batch read from resurrecting the old result", async () => {
    const value = batch(["FAILED"]),
      tasks = useTasks();
    tasks.addBatch(clone(value));
    tasks.set(job(value.items[0]));
    const old = deferred<ExportBatch>();
    vi.spyOn(api, "batch")
      .mockReturnValueOnce(old.promise)
      .mockRejectedValueOnce(new Error("offline"));
    const stale = tasks.refreshBatch(value.id),
      replacement = job(value.items[0], {
        id: "retried",
        state: "QUEUED",
        artifacts: [],
      });
    vi.spyOn(api, "retry").mockResolvedValue(replacement);
    const listener = vi.fn();
    tasks.onRetry(listener);
    const operation = tasks.retry("job-0");
    expect(tasks.batchBusy(value.id)).toBe(true);
    await operation;
    old.resolve(value);
    await stale;
    expect(tasks.batches[value.id]?.items[0]).toMatchObject({
      jobId: "retried",
      state: "QUEUED",
    });
    expect(tasks.batchErrors[value.id]).toContain("暂时无法更新");
    expect(tasks.ids).toContain("retried");
    expect(listener).toHaveBeenCalledWith("job-0", replacement);
    expect(tasks.batchBusy(value.id)).toBe(false);
    expect(summarizeBatch(tasks.batches[value.id]!).canDownload).toBe(false);
  });
  it("deduplicates repeated retry clicks and releases pending state after an error", async () => {
    const tasks = useTasks(),
      value = batch(["FAILED"]);
    tasks.addBatch(value);
    tasks.set(job(value.items[0]));
    const request = deferred<Job>();
    vi.spyOn(api, "retry")
      .mockReturnValueOnce(request.promise)
      .mockRejectedValueOnce(new Error("retry unavailable"));
    vi.spyOn(api, "batch").mockResolvedValue(value);
    const first = tasks.retry("job-0"),
      second = tasks.retry("job-0");
    expect(api.retry).toHaveBeenCalledTimes(1);
    request.resolve(job(value.items[0]));
    await Promise.all([first, second]);
    await expect(tasks.retry("job-0")).rejects.toThrow("retry unavailable");
    expect(tasks.pendingActions).toEqual([]);
  });
  it("refreshes the batch after cancelling an item without losing other successful outputs", async () => {
    const value = batch(["SUCCEEDED", "RUNNING"]),
      tasks = useTasks();
    tasks.addBatch(value);
    tasks.set(job(value.items[1]));
    vi.spyOn(api, "cancel").mockResolvedValue(
      job(value.items[1], { state: "CANCELLED" }),
    );
    vi.spyOn(api, "batch").mockResolvedValue(batch(["SUCCEEDED", "CANCELLED"]));
    await tasks.cancel("job-1");
    expect(summarizeBatch(tasks.batches[value.id]!)).toMatchObject({
      cancelled: 1,
      canDownload: true,
    });
  });
  it("coalesces overlapping polling and accepts corrupt storage without crashing", async () => {
    values.set("tart:jobIds", "{}");
    values.set("tart:batchIds", JSON.stringify(["batch-1", "batch-1", null]));
    const request = deferred<ExportBatch>();
    vi.spyOn(api, "batch").mockReturnValue(request.promise);
    vi.spyOn(api, "job").mockResolvedValue(job());
    const tasks = useTasks(),
      first = tasks.poll(),
      second = tasks.poll();
    expect(tasks.batchIds).toEqual(["batch-1"]);
    expect(api.batch).toHaveBeenCalledTimes(1);
    request.resolve(batch(["SUCCEEDED"]));
    await Promise.all([first, second]);
  });
});
