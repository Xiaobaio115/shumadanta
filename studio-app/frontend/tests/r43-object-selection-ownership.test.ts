import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import { objectSelectionApi } from "../src/api/object-selection";
import type { Job, ObjectSelectionJob } from "../src/api/types";
import { clone, recipeHash } from "../src/domain/recipe";
import { useEditor } from "../src/stores/editor";
import { useMasks } from "../src/stores/masks";
import { useObjectSelection } from "../src/stores/object-selection";
import { useWorkspace } from "../src/stores/workspace";
import { photoFixture, sourceSha256 } from "./face-detection.fixture";

let pinia: ReturnType<typeof createPinia>;
const rough: [number, number][] = [[.2, .2], [.8, .2], [.8, .8], [.2, .8]];
const refined: [number, number][] = [[.4, .3], [.6, .3], [.7, .5], [.5, .7], [.3, .5]];
function result(state: ObjectSelectionJob["state"] = "SUCCEEDED", jobId = "object-r43"): ObjectSelectionJob {
  return { jobId, photoId: "p1", state, progress: state === "SUCCEEDED" ? 1 : .2,
    errorCode: state === "FAILED" ? "OBJECT_NOT_FOUND" : null,
    selection: state === "SUCCEEDED" ? { version: "grabcut-object-v1", sourceSha256,
      width: 342, height: 512, points: clone(refined), areaRatio: .1, iterations: 5, inputPointCount: 4 } : null };
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const ownerChanges = ["photo", "mode", "layer", "baseline"] as const;
type OwnerChange = typeof ownerChanges[number];
async function changeOwner(change: OwnerChange) {
  if (change === "photo") await useEditor().open("p2");
  if (change === "mode") useWorkspace().mode = "creative";
  if (change === "layer") { useMasks().addPolygon(); useMasks().setPolygon(clone(rough)); }
  if (change === "baseline") useEditor().active!.basisId = "p1-new-baseline";
}
function drafts() {
  return clone(Object.fromEntries(Object.entries(useEditor().documents).map(([id, doc]) => [id, doc.draft])));
}
function status() {
  const store = useObjectSelection();
  return clone({ job: store.job, busy: store.busy, loading: store.loading, error: store.error, message: store.message });
}
function expectIdle() {
  expect(status()).toEqual({ job: null, busy: false, loading: false, error: "", message: "" });
}

beforeEach(async () => {
  vi.useFakeTimers();
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  pinia = createPinia(); setActivePinia(pinia);
  const ws = useWorkspace(); ws.projectId = "project"; ws.mode = "studio";
  ws.capabilities = { tools: [{ toolId: "OBJECT_REFINE", availability: "READY", implementationState: "IMPLEMENTED", reason: "" }], worker: {} };
  vi.spyOn(api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(api, "draft").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "FAST" });
  vi.spyOn(api, "preview").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "EXACT" });
  vi.spyOn(objectSelectionApi, "create").mockResolvedValue(result());
  vi.spyOn(objectSelectionApi, "get").mockResolvedValue(result());
  await useEditor().open("p1");
  useMasks().addPolygon(); useMasks().setPolygon(clone(rough));
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia);
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

describe("R43 object selection completed feedback ownership", () => {
  describe.each(ownerChanges)("after changing %s", change => {
    it.each(["SUCCEEDED", "FAILED", "CANCELLED"] as const)("clears the previous %s job and feedback", async state => {
      vi.mocked(objectSelectionApi.create).mockResolvedValue(result(state));
      const store = useObjectSelection(); await store.start();
      expect(store.job?.state).toBe(state);
      expect(store.message || store.error).toBeTruthy();
      const originalDraft = clone(useEditor().documents.p1!.draft);
      await changeOwner(change);
      expectIdle();
      expect(useEditor().documents.p1!.draft.localAdjustments[0]).toEqual(originalDraft.localAdjustments[0]);
      expect(api.cancel).not.toHaveBeenCalled();
    });

    it.each(["create-error", "poll-error", "timeout"] as const)("clears the previous %s without reviving it", async ending => {
      const pending = deferred<ObjectSelectionJob>();
      if (ending === "create-error") vi.mocked(objectSelectionApi.create).mockRejectedValue(new Error("create offline"));
      if (ending === "poll-error") {
        vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
        vi.mocked(objectSelectionApi.get).mockRejectedValue(new Error("poll offline"));
      }
      if (ending === "timeout") vi.mocked(objectSelectionApi.create).mockReturnValue(pending.promise);
      const store = useObjectSelection(), started = store.start();
      if (ending === "timeout") await vi.advanceTimersByTimeAsync(90_000);
      else await started;
      if (ending === "poll-error") await vi.advanceTimersByTimeAsync(1950);
      expect(store.error).toBeTruthy(); expect(store.canApply).toBe(true);
      await changeOwner(change);
      expectIdle();
      const before = drafts();
      if (ending === "timeout") { pending.resolve(result()); expect(await started).toBe(false); }
      await vi.advanceTimersByTimeAsync(90_000);
      expectIdle(); expect(drafts()).toEqual(before);
    });

    it.each(["resolve", "reject"] as const)("ignores a cancellation that will %s for the previous owner", async outcome => {
      vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
      const pending = deferred<Job>(); vi.mocked(api.cancel).mockReturnValue(pending.promise);
      const store = useObjectSelection(); await store.start(); const cancelled = store.cancel();
      await changeOwner(change);
      const before = drafts(), currentStatus = status();
      if (outcome === "resolve") pending.resolve({} as Job);
      else pending.reject(new Error("old cancellation offline"));
      await cancelled;
      expect(status()).toEqual(currentStatus);
      expectIdle(); expect(drafts()).toEqual(before);
      expect(api.cancel).toHaveBeenCalledExactlyOnceWith("object-r43");
    });
  });

  it("does not resurrect a completed success after leaving and returning to professional mode", async () => {
    const store = useObjectSelection(); expect(await store.start()).toBe(true);
    const before = clone(useEditor().active!.draft);
    useWorkspace().mode = "creative"; useWorkspace().mode = "studio";
    expectIdle(); expect(store.canApply).toBe(true);
    expect(useEditor().active!.draft).toEqual(before);
  });

  it("keeps completed feedback during unrelated edits within its owner", async () => {
    const store = useObjectSelection(); expect(await store.start()).toBe(true);
    const before = status();
    useEditor().color("exposureEv", .6); useMasks().setLassoFeather(.04);
    expect(status()).toEqual(before);
    expect(useMasks().selected!.mask).toMatchObject({ points: refined, feather: .04 });
  });
});

describe("R43 object selection retry and response boundaries", () => {
  it.each(["resolve", "reject"] as const)("keeps a completed retry when an earlier timed-out create will %s", async outcome => {
    const oldReply = deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.create).mockReturnValueOnce(oldReply.promise).mockResolvedValueOnce(result("SUCCEEDED", "retry-job"));
    const store = useObjectSelection(), old = store.start();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(store.error).toContain("90 秒"); expect(store.canApply).toBe(true);
    expect(await store.start()).toBe(true);
    const before = clone(useEditor().active!.draft), currentStatus = status();
    if (outcome === "resolve") oldReply.resolve(result("SUCCEEDED", "old-job"));
    else oldReply.reject(new Error("late create failure"));
    expect(await old).toBe(false);
    expect(status()).toEqual(currentStatus); expect(useEditor().active!.draft).toEqual(before);
  });

  it("rejects a foreign poll while preserving newer edits, then applies a valid retry once", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValueOnce(result("RUNNING"));
    const foreign = result("SUCCEEDED"); foreign.photoId = "p2";
    vi.mocked(objectSelectionApi.get).mockResolvedValueOnce(foreign);
    const editor = useEditor(), store = useObjectSelection(); await store.start();
    editor.color("exposureEv", .5); const before = clone(editor.active!.draft);
    await vi.advanceTimersByTimeAsync(650);
    expect(store.error).toContain("不匹配"); expect(store.canApply).toBe(true);
    expect(editor.active!.draft).toEqual(before);
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith("object-r43");
    vi.mocked(objectSelectionApi.create).mockResolvedValueOnce(result("SUCCEEDED", "retry-job"));
    const update = vi.spyOn(editor, "update");
    expect(await store.start()).toBe(true); expect(update).toHaveBeenCalledTimes(1);
    expect(editor.active!.draft.colorNodes).toEqual(before.colorNodes);
    expect(useMasks().selected!.mask).toMatchObject({ points: refined });
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
  });
});
