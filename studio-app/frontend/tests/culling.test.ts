import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { effectScope, type EffectScope } from "vue";
import { cullingApi, type CullingRun } from "../src/api/culling";
import { ApiError } from "../src/api/client";
import type { Photo } from "../src/api/types";
import { useCullingRun } from "../src/composables/useCullingRun";
import { useTasks } from "../src/stores/tasks";
import {
  keptPhotoIds,
  recommendationChanges,
  runProgress,
  scopeError,
} from "../src/domain/culling";
import { cullingRun } from "./culling.fixture";
let pinia: ReturnType<typeof createPinia>,
  scopes: EffectScope[],
  saved: Map<string, string>;
beforeEach(() => {
  vi.useFakeTimers();
  pinia = createPinia();
  setActivePinia(pinia);
  scopes = [];
  saved = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  });
  vi.spyOn(cullingApi, "list").mockResolvedValue({ items: [] });
});
afterEach(() => {
  scopes.forEach((scope) => scope.stop());
  disposePinia(pinia);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function controller() {
  const scope = effectScope();
  scopes.push(scope);
  return scope.run(() => useCullingRun("project"))!;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("culling scope and recommendation safety", () => {
  it("validates every selected photo without silently dropping non-ready, duplicate, cross-project or over-limit inputs", () => {
    const ids = Array.from({ length: 21 }, (_, index) => "p" + index);
    const photos = Object.fromEntries(
      ids.map((id) => [
        id,
        { id, projectId: "project", importState: "READY" } as Photo,
      ]),
    );
    expect(scopeError(ids, photos, "project")).toContain("21");
    expect(scopeError(ids.slice(0, 20), photos, "project")).toBe("");
    expect(scopeError([], photos, "project")).not.toBe("");
    expect(scopeError(["p0", "p0"], photos, "project")).toContain("重复");
    photos.p0!.importState = "PENDING";
    expect(scopeError(["p0"], photos, "project")).toContain("未就绪");
    photos.p0!.importState = "READY";
    photos.p0!.projectId = "another";
    expect(scopeError(["p0"], photos, "project")).not.toBe("");
    expect(scopeError(["missing"], photos, "project")).not.toBe("");
  });
  it("only proposes KEEP for unreviewed recommendations and preserves manual SKIP, KEEP and all other photos", () => {
    const run = cullingRun(["p1", "p2", "p3"]);
    run.items[0]!.decision = "SKIP";
    expect(recommendationChanges(run)).toEqual([]);
    run.items[0]!.decision = "UNREVIEWED";
    expect(recommendationChanges(run)).toEqual([
      { photoId: "p1", decision: "KEEP" },
    ]);
    expect(run.items.every((item) => item.decision === "UNREVIEWED")).toBe(
      true,
    );
    run.items[0]!.decision = "KEEP";
    expect(recommendationChanges(run)).toEqual([]);
    expect(keptPhotoIds(run)).toEqual(["p1"]);
  });
  it("counts completed, failed and cancelled items as terminal progress while keeping real active progress", () => {
    const run = cullingRun(["p1", "p2"]);
    run.items[0]!.jobState = "FAILED";
    run.items[0]!.progress = 0;
    run.items[1]!.jobState = "RUNNING";
    run.items[1]!.progress = 0.4;
    expect(runProgress(run)).toBe(0.7);
  });
});

describe("culling controller persistence and concurrency", () => {
  it("restores the last run and tracks ANALYZE jobs for the task center", async () => {
    const run = cullingRun();
    saved.set("tart:culling:last:project", JSON.stringify(run.id));
    const get = vi.spyOn(cullingApi, "get").mockResolvedValue(run);
    const c = controller();
    await c.init();
    expect(get).toHaveBeenCalledWith(run.id);
    expect(c.run.value).toEqual(run);
    expect(useTasks().ids).toEqual(run.items.map((item) => item.jobId));
  });
  it("reuses the idempotency key after an uncertain network failure, including a dialog re-open", async () => {
    const create = vi
      .spyOn(cullingApi, "create")
      .mockRejectedValueOnce(new ApiError(0, "OFFLINE", "断开"));
    const first = controller();
    await first.create(["p1", "p2"]);
    const key = create.mock.calls[0]![2];
    scopes[0]!.stop();
    create.mockResolvedValue(cullingRun());
    const second = controller();
    await second.create(["p1", "p2"]);
    expect(create.mock.calls[1]![2]).toBe(key);
    expect(saved.has("tart:culling:pending:project")).toBe(false);
  });
  it("blocks updates after a 409 until the user explicitly reloads, retaining the old decision", async () => {
    const run = cullingRun();
    vi.spyOn(cullingApi, "get").mockResolvedValue(run);
    const patch = vi
      .spyOn(cullingApi, "decide")
      .mockRejectedValue(new ApiError(409, "CONFLICT", "版本冲突"));
    const c = controller();
    await c.choose(run.id);
    await c.decide([{ photoId: "p1", decision: "SKIP" }]);
    expect(c.conflict.value).toBe(true);
    expect(c.run.value!.items[0]!.decision).toBe("UNREVIEWED");
    await c.decide([{ photoId: "p1", decision: "KEEP" }]);
    await vi.advanceTimersByTimeAsync(10000);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(cullingApi.get).toHaveBeenCalledTimes(1);
    const latest = structuredClone(run);
    latest.version = 1;
    latest.items[0]!.decision = "SKIP";
    vi.mocked(cullingApi.get).mockResolvedValue(latest);
    await c.refresh();
    expect(c.conflict.value).toBe(false);
    expect(c.run.value!.items[0]!.decision).toBe("SKIP");
    expect(recommendationChanges(c.run.value!)).toEqual([]);
  });
  it("does not let a late polling response replace a newer saved decision", async () => {
    const old = cullingRun();
    const get = vi.spyOn(cullingApi, "get").mockResolvedValue(old);
    const c = controller();
    await c.choose(old.id);
    const late = deferred<CullingRun>();
    get.mockReturnValueOnce(late.promise);
    const polling = c.refresh(false);
    const newer = structuredClone(old);
    newer.version = 1;
    newer.items[0]!.decision = "KEEP";
    vi.spyOn(cullingApi, "decide").mockResolvedValue(newer);
    await c.decide([{ photoId: "p1", decision: "KEEP" }]);
    late.resolve(old);
    await polling;
    expect(c.run.value!.version).toBe(1);
    expect(keptPhotoIds(c.run.value!)).toEqual(["p1"]);
  });
  it("ignores a late response from an old history selection", async () => {
    const late = deferred<CullingRun>();
    const newest = cullingRun();
    newest.id = "cull-2";
    vi.spyOn(cullingApi, "get")
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(newest);
    const c = controller();
    const first = c.choose("cull-1");
    await c.choose("cull-2");
    late.resolve(cullingRun());
    await first;
    expect(c.selectedId.value).toBe("cull-2");
    expect(c.run.value!.id).toBe("cull-2");
  });
  it("retries the failed job then reads its replacement job ID without resetting its manual decision", async () => {
    const run = cullingRun();
    run.state = "PARTIAL";
    run.items[1]!.jobState = "FAILED";
    run.items[1]!.decision = "SKIP";
    vi.spyOn(cullingApi, "get").mockResolvedValueOnce(run);
    const c = controller();
    await c.choose(run.id);
    const updated = structuredClone(run);
    updated.state = "RUNNING";
    updated.items[1]!.jobState = "QUEUED";
    updated.items[1]!.jobId = "replacement";
    vi.mocked(cullingApi.get).mockResolvedValue(updated);
    const retry = vi
      .spyOn(useTasks(), "retry")
      .mockResolvedValue({ id: "replacement" } as any);
    await c.jobs(["analyze-p2"], true);
    expect(retry).toHaveBeenCalledWith("analyze-p2");
    expect(c.run.value!.items[1]!.jobId).toBe("replacement");
    expect(c.run.value!.items[1]!.decision).toBe("SKIP");
  });
  it("polls through failure and resumes after connection recovery, and stops on disposal", async () => {
    const run = cullingRun();
    run.state = "RUNNING";
    const get = vi
      .spyOn(cullingApi, "get")
      .mockResolvedValueOnce(run)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(cullingRun());
    const c = controller();
    await c.choose(run.id);
    await vi.advanceTimersByTimeAsync(1200);
    expect(c.readError.value).toContain("offline");
    await vi.advanceTimersByTimeAsync(1200);
    expect(c.run.value!.state).toBe("SUCCEEDED");
    expect(c.readError.value).toBe("");
    scopes[0]!.stop();
    const count = get.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(get).toHaveBeenCalledTimes(count);
  });
});
