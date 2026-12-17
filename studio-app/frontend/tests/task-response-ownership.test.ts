import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { api, ApiError } from "../src/api/client";
import type { ExportBatch, Job, JobState, Photo } from "../src/api/types";
import { useTasks } from "../src/stores/tasks";

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function job(state: JobState = "RUNNING", id = "job-1"): Job {
  return { id, type: "PREVIEW", state, photoId: "photo-1", revisionId: "rev-1",
    progress: state === "SUCCEEDED" ? 1 : 0.2, stage: "render", request: {}, artifacts: [],
    createdAt: "2026-12-03T00:00:00Z", updatedAt: "2026-12-03T00:00:00Z" };
}
function batch(): ExportBatch {
  return { id: "batch-1", projectId: "project-1", options: { format: "PNG" },
    createdAt: "2026-12-03T00:00:00Z", items: [{ id: "item-1", photoId: "photo-1",
      revisionId: "rev-1", jobId: "job-1", outputName: "photo.png", state: "RUNNING", artifacts: [] }] };
}
let pinia: ReturnType<typeof createPinia>, values: Map<string, string>;
beforeEach(() => {
  values = new Map();
  vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
  pinia = createPinia(); setActivePinia(pinia);
  vi.spyOn(api, "photo").mockResolvedValue({ id: "photo-1", displayName: "photo.png" } as Photo);
});
afterEach(() => { disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

async function startRead(tasks: ReturnType<typeof useTasks>, request: ReturnType<typeof deferred<Job>>) {
  const started = deferred<void>();
  vi.spyOn(api, "job").mockImplementation(() => { started.resolve(); return request.promise; });
  const poll = tasks.poll(); await started.promise; return { poll };
}

describe("task read ownership across cancel, retry and disposal", () => {
  it("keeps a newer export completion when an older cancel response arrives and batch refresh fails", async () => {
    const tasks = useTasks(), response = deferred<Job>(); tasks.addBatch(batch());
    const running = { ...job(), type: "EXPORT" as const, request: { batchId: "batch-1" } };
    tasks.set(running); vi.spyOn(api, "cancel").mockReturnValue(response.promise);
    vi.spyOn(api, "batch").mockRejectedValue(new Error("offline"));
    const action = tasks.cancel("job-1");
    tasks.set({ ...running, state: "SUCCEEDED" });
    tasks.addBatch({ ...batch(), items: batch().items.map(i => ({ ...i, state: "SUCCEEDED" })) });
    response.resolve({ ...running, state: "CANCEL_REQUESTED" }); await action;
    expect(tasks.jobs["job-1"]?.state).toBe("SUCCEEDED");
    expect(tasks.batches["batch-1"]?.items[0]?.state).toBe("SUCCEEDED");
  });
  it("resuming while a read is pending schedules only one polling timer", async () => {
    vi.useFakeTimers();
    const tasks = useTasks(), response = deferred<Job>(), started = deferred<void>(); tasks.set(job());
    vi.spyOn(api, "job").mockImplementation(() => { started.resolve(); return response.promise; });
    tasks.start(); await started.promise; tasks.stop(); tasks.start(); response.resolve(job());
    await tasks.poll(); await Promise.resolve();
    expect(vi.getTimerCount()).toBe(1); tasks.stop(); expect(vi.getTimerCount()).toBe(0);
  });
  it("preserves a separately published completion while a cancel receipt is delayed", async () => {
    const tasks = useTasks(), response = deferred<Job>(); tasks.set(job());
    vi.spyOn(api, "cancel").mockReturnValue(response.promise);
    const action = tasks.cancel("job-1"); tasks.set(job("SUCCEEDED"));
    response.resolve(job("CANCEL_REQUESTED")); await action;
    expect(tasks.jobs["job-1"]?.state).toBe("SUCCEEDED");
  });
  it("does not refresh the batch while its cancellation is pending", async () => {
    const tasks = useTasks(), response = deferred<Job>(); tasks.addBatch(batch());
    tasks.set({ ...job(), type: "EXPORT", request: { batchId: "batch-1" } });
    vi.spyOn(api, "cancel").mockReturnValue(response.promise);
    vi.spyOn(api, "batch").mockResolvedValue({ ...batch(), items: [] });
    vi.spyOn(api, "job").mockResolvedValue(job());
    const action = tasks.cancel("job-1"); await tasks.poll(true);
    expect(api.batch).not.toHaveBeenCalled(); expect(api.job).not.toHaveBeenCalled();
    response.resolve({ ...job("CANCELLED"), type: "EXPORT", request: { batchId: "batch-1" } });
    await action; expect(api.batch).toHaveBeenCalledTimes(1);
  });
  it("a directly published batch invalidates an older batch read", async () => {
    const tasks = useTasks(), response = deferred<ExportBatch>(); tasks.addBatch(batch());
    vi.spyOn(api, "batch").mockReturnValue(response.promise);
    const read = tasks.refreshBatch("batch-1"); tasks.addBatch({ ...batch(), items: [] });
    response.resolve(batch()); expect(await read).toBeUndefined();
    expect(tasks.batches["batch-1"]?.items).toEqual([]);
  });
  it("stopping the timer still permits an explicit refresh", async () => {
    const tasks = useTasks(); tasks.set(job()); tasks.stop();
    vi.spyOn(api, "job").mockResolvedValue(job("SUCCEEDED")); await tasks.poll(true);
    expect(tasks.jobs["job-1"]?.state).toBe("SUCCEEDED");
  });
  it("does not resurrect a cancelled task or notify preview listeners from an older read", async () => {
    const tasks = useTasks(), read = deferred<Job>(); tasks.set(job());
    const listener = vi.fn(); tasks.onUpdate(listener);
    const { poll } = await startRead(tasks, read);
    vi.spyOn(api, "cancel").mockResolvedValue(job("CANCELLED"));
    await tasks.cancel("job-1"); read.resolve(job()); await poll;
    expect(tasks.jobs["job-1"]?.state).toBe("CANCELLED");
    expect(tasks.active).toHaveLength(0);
    expect(listener.mock.calls.map(([value]) => value.state)).toEqual(["CANCELLED"]);
  });
  it.each([404, 503])("ignores obsolete HTTP %s after a successful cancel", async (status) => {
    const tasks = useTasks(), read = deferred<Job>(); tasks.set(job());
    const { poll } = await startRead(tasks, read);
    vi.spyOn(api, "cancel").mockResolvedValue(job("CANCELLED"));
    await tasks.cancel("job-1"); read.reject(new ApiError(status, "STALE", "old response")); await poll;
    expect(tasks.ids).toContain("job-1");
    expect(JSON.parse(values.get("tart:jobIds")!)).toContain("job-1");
    expect(tasks.pollError).toBe("");
  });
  it("invalidates a read as soon as cancel starts and skips reads during the pending action", async () => {
    const tasks = useTasks(), read = deferred<Job>(), cancel = deferred<Job>(); tasks.set(job());
    const { poll } = await startRead(tasks, read);
    vi.spyOn(api, "cancel").mockReturnValue(cancel.promise);
    const listener = vi.fn(); tasks.onUpdate(listener);
    const action = tasks.cancel("job-1"); read.resolve(job("SUCCEEDED")); await poll;
    expect(listener).not.toHaveBeenCalled();
    await tasks.poll(true); expect(api.job).toHaveBeenCalledTimes(1);
    cancel.resolve(job("CANCELLED")); await action;
    expect(tasks.jobs["job-1"]?.state).toBe("CANCELLED");
  });
  it("accepts the server's already-completed response to cancel", async () => {
    const tasks = useTasks(); tasks.set(job());
    vi.spyOn(api, "cancel").mockResolvedValue(job("SUCCEEDED"));
    await tasks.cancel("job-1");
    expect(tasks.jobs["job-1"]?.state).toBe("SUCCEEDED");
  });
  it("resumes fresh polling after a failed cancel without accepting the pre-action read", async () => {
    const tasks = useTasks(), read = deferred<Job>(); tasks.set(job());
    const { poll } = await startRead(tasks, read);
    vi.spyOn(api, "cancel").mockRejectedValue(new Error("connection lost"));
    await expect(tasks.cancel("job-1")).rejects.toThrow("connection lost");
    read.resolve(job("RETRY_WAIT")); await poll;
    expect(tasks.jobs["job-1"]?.state).toBe("RUNNING");
    vi.mocked(api.job).mockResolvedValue(job("SUCCEEDED")); await tasks.poll();
    expect(tasks.jobs["job-1"]?.state).toBe("SUCCEEDED");
    expect(tasks.pendingActions).toEqual([]);
  });
  it("keeps the original terminal job and tracks the replacement when retry overlaps an old read", async () => {
    const tasks = useTasks(), read = deferred<Job>(); tasks.set(job());
    const { poll } = await startRead(tasks, read);
    tasks.set(job("FAILED"));
    vi.spyOn(api, "retry").mockResolvedValue(job("QUEUED", "replacement"));
    const listener = vi.fn(); tasks.onRetry(listener);
    await tasks.retry("job-1"); read.resolve(job()); await poll;
    expect(tasks.jobs["job-1"]?.state).toBe("FAILED");
    expect(tasks.jobs.replacement?.state).toBe("QUEUED");
    expect(tasks.active.map(j => j.id)).toEqual(["replacement"]);
    expect(listener).toHaveBeenCalledExactlyOnceWith("job-1", job("QUEUED", "replacement"));
  });
  it.each(["success", "missing"])("a direct authoritative update supersedes an earlier %s read", async (outcome) => {
    const tasks = useTasks(), read = deferred<Job>(); tasks.set(job());
    const { poll } = await startRead(tasks, read); tasks.set(job("SUCCEEDED"));
    if (outcome === "success") read.resolve(job());
    else read.reject(new ApiError(404, "NOT_FOUND", "old missing"));
    await poll;
    expect(tasks.jobs["job-1"]?.state).toBe("SUCCEEDED");
    expect(tasks.ids).toContain("job-1"); expect(tasks.pollError).toBe("");
  });
  it("still reports a current missing job without losing unrelated work", async () => {
    const tasks = useTasks(); tasks.add("missing"); tasks.set(job("SUCCEEDED"));
    vi.spyOn(api, "job").mockRejectedValue(new ApiError(404, "NOT_FOUND", "missing"));
    await tasks.poll();
    expect(tasks.ids).toEqual(["job-1"]); expect(tasks.pollError).toContain("暂时无法更新");
    await tasks.poll(); expect(api.job).toHaveBeenCalledTimes(1);
  });
  it("does not write late job results, notify listeners or execute a queued force refresh after disposal", async () => {
    const tasks = useTasks(), read = deferred<Job>(); tasks.set(job());
    const { poll } = await startRead(tasks, read), queued = tasks.poll(true);
    const listener = vi.fn(); tasks.onUpdate(listener); const saved = values.get("tart:jobIds");
    tasks.$dispose(); read.resolve(job("SUCCEEDED")); await Promise.all([poll, queued]);
    expect(tasks.jobs["job-1"]?.state).toBe("RUNNING");
    expect(listener).not.toHaveBeenCalled(); expect(api.job).toHaveBeenCalledTimes(1);
    expect(values.get("tart:jobIds")).toBe(saved);
  });
  it("does not advance from batch reads to job reads after disposal", async () => {
    const tasks = useTasks(), read = deferred<ExportBatch>(); tasks.addBatch(batch());
    vi.spyOn(api, "batch").mockReturnValue(read.promise);
    vi.spyOn(api, "job").mockResolvedValue(job());
    const poll = tasks.poll(); tasks.$dispose();
    read.resolve({ ...batch(), items: [] }); await poll;
    expect(tasks.batches["batch-1"]?.items).toHaveLength(1);
    expect(api.job).not.toHaveBeenCalled(); expect(api.photo).not.toHaveBeenCalled();
  });
  it("does not publish photo names returned after disposal", async () => {
    const tasks = useTasks(), read = deferred<Photo>(), started = deferred<void>(); tasks.addBatch(batch());
    vi.spyOn(api, "batch").mockResolvedValue(batch()); vi.spyOn(api, "job").mockResolvedValue(job());
    vi.mocked(api.photo).mockImplementation(() => { started.resolve(); return read.promise; });
    const poll = tasks.poll(); await started.promise; tasks.$dispose();
    read.resolve({ id: "photo-1", displayName: "late.png" } as Photo); await poll;
    expect(tasks.photoNames).toEqual({});
  });
  it("returns an accepted action response but does not publish its replacement after disposal", async () => {
    const tasks = useTasks(), response = deferred<Job>(); tasks.set(job("FAILED"));
    vi.spyOn(api, "retry").mockReturnValue(response.promise);
    const listener = vi.fn(); tasks.onRetry(listener);
    const action = tasks.retry("job-1"); tasks.$dispose(); response.resolve(job("QUEUED", "replacement"));
    expect((await action).id).toBe("replacement");
    expect(tasks.jobs.replacement).toBeUndefined(); expect(tasks.ids).toEqual(["job-1"]);
    expect(listener).not.toHaveBeenCalled();
  });
});