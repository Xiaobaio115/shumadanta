import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { effectScope, type EffectScope } from "vue";
import { ApiError } from "../src/api/client";
import {
  cullingApi,
  type CullingRun,
  type CullingRunSummary,
} from "../src/api/culling";
import type { Job } from "../src/api/types";
import { useCullingRun } from "../src/composables/useCullingRun";
import { useTasks } from "../src/stores/tasks";
import { cullingRun } from "./culling.fixture";

let pinia: ReturnType<typeof createPinia>;
let scopes: EffectScope[];
let saved: Map<string, string>;
const lastKey = "tart:culling:last:project";
const pendingKey = "tart:culling:pending:project";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function controller() {
  const scope = effectScope();
  scopes.push(scope);
  return scope.run(() => useCullingRun("project"))!;
}
function run(id = "cull-1", version = 0): CullingRun {
  const value = cullingRun();
  value.id = id;
  value.version = version;
  // Manual choices must survive every read/action interleaving.
  value.items[0]!.decision = "SKIP";
  value.items[1]!.decision = "KEEP";
  return value;
}
function summary(value: CullingRun): CullingRunSummary {
  const { items, groups, ...result } = value;
  return result;
}

beforeEach(() => {
  vi.useFakeTimers();
  saved = new Map();
  scopes = [];
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  });
  pinia = createPinia();
  setActivePinia(pinia);
  vi.spyOn(cullingApi, "list").mockResolvedValue({ items: [] });
});
afterEach(() => {
  scopes.forEach((scope) => scope.stop());
  disposePinia(pinia);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("R43 history request ordering", () => {
  it.each(["success", "failure"])(
    "ignores an older list %s after the newest list succeeds",
    async (outcome) => {
      const older = deferred<{ items: CullingRunSummary[] }>();
      const newer = deferred<{ items: CullingRunSummary[] }>();
      vi.mocked(cullingApi.list)
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise);
      const c = controller();
      const first = c.list(),
        second = c.list();
      const latest = summary(run("cull-2", 2));
      newer.resolve({ items: [latest] });
      await second;
      if (outcome === "success") older.resolve({ items: [summary(run())] });
      else older.reject(new Error("obsolete-list-error"));
      await first;
      expect(c.recent.value).toEqual([latest]);
      expect(c.listError.value).toBe("");
      expect(c.listing.value).toBe(false);
    },
  );

  it.each(["success", "failure"])(
    "an older list %s cannot unlock a newer pending list",
    async (outcome) => {
      const older = deferred<{ items: CullingRunSummary[] }>();
      const newer = deferred<{ items: CullingRunSummary[] }>();
      vi.mocked(cullingApi.list)
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise);
      const c = controller();
      const first = c.list(),
        second = c.list();
      if (outcome === "success") older.resolve({ items: [summary(run())] });
      else older.reject(new Error("obsolete-list-error"));
      await first;
      expect(c.listing.value).toBe(true);
      expect(c.listError.value).toBe("");
      expect(c.recent.value).toEqual([]);
      newer.resolve({ items: [summary(run("cull-2"))] });
      await second;
      expect(c.listing.value).toBe(false);
    },
  );

  it("keeps the latest list failure when an older success arrives afterwards", async () => {
    const older = deferred<{ items: CullingRunSummary[] }>();
    const newer = deferred<{ items: CullingRunSummary[] }>();
    vi.mocked(cullingApi.list)
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    const c = controller();
    const first = c.list(),
      second = c.list();
    newer.reject(new Error("current-list-error"));
    await second;
    older.resolve({ items: [summary(run())] });
    await first;
    expect(c.listError.value).toContain("current-list-error");
    expect(c.recent.value).toEqual([]);
  });

  it("preserves a refreshed summary when the toolbar's parallel list returns its older snapshot", async () => {
    const old = run();
    const updated = run(old.id, 1);
    updated.state = "PARTIAL";
    updated.failed = 1;
    updated.completed = 1;
    const other = summary(run("cull-2"));
    const get = vi.spyOn(cullingApi, "get").mockResolvedValueOnce(old);
    const c = controller();
    await c.choose(old.id);
    const listing = deferred<{ items: CullingRunSummary[] }>();
    const reading = deferred<CullingRun>();
    vi.mocked(cullingApi.list).mockReturnValueOnce(listing.promise);
    get.mockReturnValueOnce(reading.promise);
    // CullingDialog's toolbar invokes list() and refresh() without awaiting either.
    const listRequest = c.list(),
      readRequest = c.refresh();
    reading.resolve(updated);
    await readRequest;
    listing.resolve({ items: [summary(old), other] });
    await listRequest;
    expect(c.recent.value.find((item) => item.id === old.id)).toMatchObject(
      summary(updated),
    );
    expect(c.recent.value.find((item) => item.id === other.id)).toEqual(other);
    expect(c.run.value).toEqual(updated);
    expect(c.run.value!.items.map((item) => item.decision)).toEqual([
      "SKIP",
      "KEEP",
    ]);
  });

  it("allows a list started after the last detail read to update that summary", async () => {
    const old = run();
    vi.spyOn(cullingApi, "get").mockResolvedValue(old);
    const c = controller();
    await c.choose(old.id);
    const latest = summary(run(old.id, 2));
    const listing = deferred<{ items: CullingRunSummary[] }>();
    vi.mocked(cullingApi.list).mockReturnValueOnce(listing.promise);
    const request = c.list();
    listing.resolve({ items: [latest] });
    await request;
    expect(c.recent.value).toEqual([latest]);
    expect(c.run.value).toEqual(old);
  });
});

describe("R43 selection/read guards already protect manual decisions", () => {
  it.each(["success", "failure"])(
    "ignores a former selection's late %s while the new selection is still loading",
    async (outcome) => {
      const old = deferred<CullingRun>(),
        current = deferred<CullingRun>();
      vi.spyOn(cullingApi, "get")
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(current.promise);
      const c = controller();
      const first = c.choose("cull-1"),
        second = c.choose("cull-2");
      if (outcome === "success") old.resolve(run());
      else old.reject(new Error("old-selection-error"));
      await first;
      expect(c.selectedId.value).toBe("cull-2");
      expect(c.loading.value).toBe(true);
      expect(c.readError.value).toBe("");
      expect(c.run.value).toBeNull();
      current.resolve(run("cull-2", 3));
      await second;
      expect(c.run.value).toEqual(run("cull-2", 3));
      expect(JSON.parse(saved.get(lastKey)!)).toBe("cull-2");
    },
  );

  it.each(["success", "failure"])(
    "ignores an older refresh %s after the new refresh has accepted manual choices",
    async (outcome) => {
      const get = vi.spyOn(cullingApi, "get").mockResolvedValueOnce(run());
      const c = controller();
      await c.choose("cull-1");
      const old = deferred<CullingRun>(),
        current = deferred<CullingRun>();
      get.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
      const first = c.refresh(false),
        second = c.refresh();
      current.resolve(run("cull-1", 3));
      await second;
      if (outcome === "success") old.resolve(cullingRun());
      else old.reject(new Error("old-refresh-error"));
      await first;
      expect(c.run.value).toEqual(run("cull-1", 3));
      expect(c.readError.value).toBe("");
      expect(c.loading.value).toBe(false);
    },
  );
});

describe("R43 job action completion belongs to its original selection", () => {
  it.each([true, false])(
    "does not publish an old job failure after switching batches (retry=%s)",
    async (retry) => {
      const original = run();
      const next = run("cull-2", 2);
      const get = vi.spyOn(cullingApi, "get").mockResolvedValueOnce(original);
      const c = controller();
      await c.choose(original.id);
      const action = deferred<Job>();
      vi.spyOn(useTasks(), retry ? "retry" : "cancel").mockReturnValueOnce(
        action.promise,
      );
      const reading = deferred<CullingRun>();
      const readStarted = deferred<void>();
      get
        .mockImplementationOnce(() => {
          readStarted.resolve();
          return reading.promise;
        })
        .mockResolvedValueOnce(next);
      const request = c.jobs([original.items[0]!.jobId], retry);
      action.reject(new Error("previous-batch-action-failed"));
      await readStarted.promise;
      expect(c.busy.value).toBe("");
      expect(c.loading.value).toBe(false);
      // The history select is enabled while the action's background read is pending.
      await c.choose(next.id);
      reading.resolve(original);
      await request;
      expect(c.run.value).toEqual(next);
      expect(c.actionError.value).toBe("");
      expect(c.readError.value).toBe("");
      expect(JSON.parse(saved.get(lastKey)!)).toBe(next.id);
    },
  );

  it("does not overwrite a newer decision conflict with an old retry failure", async () => {
    const original = run();
    const get = vi.spyOn(cullingApi, "get").mockResolvedValueOnce(original);
    const c = controller();
    await c.choose(original.id);
    vi.spyOn(useTasks(), "retry").mockRejectedValueOnce(
      new Error("obsolete-retry-failure"),
    );
    const reading = deferred<CullingRun>(),
      readStarted = deferred<void>();
    get.mockImplementationOnce(() => {
      readStarted.resolve();
      return reading.promise;
    });
    const request = c.jobs([original.items[0]!.jobId], true);
    await readStarted.promise;
    vi.spyOn(cullingApi, "decide").mockRejectedValueOnce(
      new ApiError(409, "CONFLICT", "version-conflict"),
    );
    await c.decide([{ photoId: "p1", decision: "KEEP" }]);
    const conflictMessage = c.actionError.value;
    expect(c.conflict.value).toBe(true);
    reading.resolve(original);
    await request;
    expect(c.actionError.value).toBe(conflictMessage);
    expect(c.run.value!.items[0]!.decision).toBe("SKIP");
    await vi.advanceTimersByTimeAsync(10000);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("does not change disposed state when a job's delayed read finishes", async () => {
    const original = run();
    const get = vi.spyOn(cullingApi, "get").mockResolvedValueOnce(original);
    const c = controller();
    await c.choose(original.id);
    vi.spyOn(useTasks(), "cancel").mockRejectedValueOnce(
      new Error("cancel-failed"),
    );
    const reading = deferred<CullingRun>(),
      readStarted = deferred<void>();
    get.mockImplementationOnce(() => {
      readStarted.resolve();
      return reading.promise;
    });
    const request = c.jobs([original.items[0]!.jobId], false);
    await readStarted.promise;
    scopes[0]!.stop();
    const errorAtDisposal = c.actionError.value;
    reading.resolve(original);
    await request;
    expect(c.actionError.value).toBe(errorAtDisposal);
    await vi.advanceTimersByTimeAsync(10000);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("still reports a current action failure and refreshes replacement jobs without losing SKIP/KEEP", async () => {
    const original = run();
    const updated = run();
    updated.items[1]!.jobId = "replacement-job";
    const get = vi.spyOn(cullingApi, "get").mockResolvedValueOnce(original);
    const c = controller();
    await c.choose(original.id);
    const failed = deferred<Job>(),
      succeeded = deferred<Job>();
    vi.spyOn(useTasks(), "retry")
      .mockReturnValueOnce(failed.promise)
      .mockReturnValueOnce(succeeded.promise);
    const reading = deferred<CullingRun>(),
      readStarted = deferred<void>();
    get.mockImplementationOnce(() => {
      readStarted.resolve();
      return reading.promise;
    });
    const request = c.jobs(
      original.items.map((item) => item.jobId),
      true,
    );
    failed.reject(new Error("current-retry-failure"));
    succeeded.resolve({ id: "replacement-job" } as Job);
    await readStarted.promise;
    reading.resolve(updated);
    await request;
    expect(c.actionError.value).toContain(
      "1 项操作失败：current-retry-failure",
    );
    expect(c.run.value).toEqual(updated);
    expect(useTasks().ids).toContain("replacement-job");
  });
});

describe("R43 delayed create receipts across dialog reopen", () => {
  it.each(["cull-2", ""])(
    "keeps the reopened dialog's explicit selection %j when a closed dialog's create returns",
    async (selection) => {
      saved.set(lastKey, JSON.stringify(""));
      const creation = deferred<CullingRun>();
      vi.spyOn(cullingApi, "create").mockReturnValueOnce(creation.promise);
      vi.spyOn(cullingApi, "get").mockResolvedValue(run("cull-2"));
      const old = controller();
      const request = old.create(["p1", "p2"]);
      scopes[0]!.stop();
      const current = controller();
      await current.choose(selection);
      creation.resolve(run());
      await request;
      expect(current.selectedId.value).toBe(selection);
      expect(JSON.parse(saved.get(lastKey)!)).toBe(selection);
      expect(useTasks().ids).toContain("analyze-p1");
    },
  );

  it("keeps a newer create's idempotency receipt when an older closed create completes", async () => {
    const older = deferred<CullingRun>(),
      newer = deferred<CullingRun>();
    const create = vi
      .spyOn(cullingApi, "create")
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    const old = controller();
    const first = old.create(["p1"]);
    scopes[0]!.stop();
    const current = controller();
    const second = current.create(["p2"]);
    const pending = saved.get(pendingKey);
    older.resolve(run());
    await first;
    expect(saved.get(pendingKey)).toBe(pending);
    newer.reject(new Error("new-request-connection-lost"));
    await second;
    create.mockResolvedValueOnce(run("cull-2"));
    await current.create(["p2"]);
    expect(create.mock.calls[2]![2]).toBe(create.mock.calls[1]![2]);
    expect(saved.has(pendingKey)).toBe(false);
  });

  it("still remembers a successful closed-dialog creation when no newer selection replaced it", async () => {
    const creation = deferred<CullingRun>();
    vi.spyOn(cullingApi, "create").mockReturnValueOnce(creation.promise);
    const c = controller();
    const request = c.create(["p1", "p2"]);
    scopes[0]!.stop();
    creation.resolve(run());
    await request;
    expect(JSON.parse(saved.get(lastKey)!)).toBe("cull-1");
    expect(saved.has(pendingKey)).toBe(false);
    expect(useTasks().ids).toEqual(["analyze-p1", "analyze-p2"]);
    expect(c.run.value).toBeNull();
  });
});
