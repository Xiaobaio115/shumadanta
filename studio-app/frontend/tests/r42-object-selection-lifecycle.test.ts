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
function result(state: ObjectSelectionJob["state"] = "SUCCEEDED", jobId = "object-r42"): ObjectSelectionJob {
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

describe("R42 object selection task ownership", () => {
  it("rejects a pending lasso even when canvas editing has been hidden", async () => {
    const masks = useMasks(), store = useObjectSelection();
    masks.addPolygon(); masks.editing = false;
    const before = clone(useEditor().active!.draft);
    expect(store.canApply).toBe(false);
    expect(await store.start()).toBe(false);
    expect(objectSelectionApi.create).not.toHaveBeenCalled();
    expect(useEditor().active!.draft).toEqual(before);
  });

  it("abandons refinement when the user starts redrawing, before new points are committed", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    const pending = deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.get).mockReturnValue(pending.promise);
    const store = useObjectSelection(), masks = useMasks();
    await store.start(); await vi.advanceTimersByTimeAsync(650);
    masks.editPolygon();
    expect(store.busy).toBe(false);
    expect(api.cancel).toHaveBeenCalledWith("object-r42");
    pending.resolve(result()); await Promise.resolve();
    expect(masks.selected!.mask).toMatchObject({ points: rough });
    expect(masks.drawingLasso).toBe(true);
    expect(store.canApply).toBe(false);
  });

  it.each(["undo", "redo", "undo-redo"])("invalidates a task on %s even if polygon points stay identical", async action => {
    const editor = useEditor(), store = useObjectSelection();
    editor.color("exposureEv", .7);
    if (action === "redo") editor.undoDraft();
    const pending = deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.create).mockReturnValue(pending.promise);
    const started = store.start();
    if (action === "redo") editor.redoDraft();
    else { editor.undoDraft(); if (action === "undo-redo") editor.redoDraft(); }
    const before = clone(editor.active!.draft), canRedo = editor.canRedoDraft;
    expect(store.busy).toBe(false);
    pending.resolve(result()); expect(await started).toBe(false);
    expect(editor.active!.draft).toEqual(before);
    expect(editor.canRedoDraft).toBe(canRedo);
  });

  it.each(["document", "source", "source-photo", "width", "project", "import", "base", "baseline", "locked", "conflict", "capability"])(
    "releases and cancels a queued task immediately when %s changes", async change => {
      vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
      const store = useObjectSelection(), editor = useEditor(), ws = useWorkspace();
      await store.start();
      if (change === "document") editor.documents.p1 = clone(editor.active!);
      if (change === "source") editor.active!.draft.source!.originalSha256 = "f".repeat(64);
      if (change === "source-photo") editor.active!.draft.source!.photoId = "p2";
      if (change === "width") editor.active!.photo.width = 100;
      if (change === "project") editor.active!.photo.projectId = "other";
      if (change === "import") editor.active!.photo.importState = "FAILED";
      if (change === "base") editor.active!.base = clone(editor.active!.base);
      if (change === "baseline") editor.baselineEpoch++;
      if (change === "locked") editor.active!.busy = true;
      if (change === "conflict") editor.active!.conflict = true;
      if (change === "capability") ws.capabilities!.tools = [];
      expect(store.busy).toBe(false);
      expect(api.cancel).toHaveBeenCalledExactlyOnceWith("object-r42");
      const before = clone(editor.active!.draft);
      await vi.advanceTimersByTimeAsync(90_000);
      expect(objectSelectionApi.get).not.toHaveBeenCalled();
      expect(editor.active!.draft).toEqual(before);
      expect(store.error).not.toContain("90 秒");
    },
  );

  it.each(["photo", "mode", "layer", "points"])("does not revive an in-flight poll after %s switches away and back", async change => {
    const editor = useEditor(), masks = useMasks(), ws = useWorkspace();
    const firstId = masks.selectedId;
    masks.addPolygon(); masks.setPolygon(clone(rough)); const secondId = masks.selectedId;
    masks.select(firstId);
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    const pending = deferred<ObjectSelectionJob>(); vi.mocked(objectSelectionApi.get).mockReturnValue(pending.promise);
    const store = useObjectSelection(); await store.start(); await vi.advanceTimersByTimeAsync(650);
    const signal = vi.mocked(objectSelectionApi.get).mock.calls[0]![2]!;
    if (change === "photo") { ws.photoId = "p2"; ws.photoId = "p1"; }
    if (change === "mode") { ws.mode = "creative"; ws.mode = "studio"; }
    if (change === "layer") { masks.select(secondId); masks.select(firstId); }
    if (change === "points") { masks.setPolygon(clone(refined)); editor.undoDraft(); }
    const before = clone(editor.active!.draft);
    expect(signal.aborted).toBe(true); expect(store.busy).toBe(false);
    pending.resolve(result()); await Promise.resolve();
    expect(editor.active!.draft).toEqual(before);
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith("object-r42");
  });

  it("does not reset progress when start is invoked again during a task", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    const store = useObjectSelection(); await store.start(); const message = store.message;
    expect(await store.start()).toBe(false);
    expect(store.message).toBe(message);
    expect(objectSelectionApi.create).toHaveBeenCalledTimes(1);
  });

  it("cancels a known active job on disposal and ignores its late poll", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    const pending = deferred<ObjectSelectionJob>(); vi.mocked(objectSelectionApi.get).mockReturnValue(pending.promise);
    const store = useObjectSelection(), editor = useEditor();
    await store.start(); await vi.advanceTimersByTimeAsync(650);
    const before = clone(editor.active!.draft); store.$dispose();
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith("object-r42");
    expect(store.busy).toBe(false);
    pending.resolve(result()); await Promise.resolve();
    expect(editor.active!.draft).toEqual(before);
  });
});

describe("R42 object selection failure and draft boundaries", () => {
  it.each(["FAILED", "CANCELLED"] as const)("clears running progress on %s and preserves later user edits", async state => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    vi.mocked(objectSelectionApi.get).mockResolvedValue(result(state));
    const store = useObjectSelection(), editor = useEditor(); await store.start();
    editor.color("exposureEv", .8); const before = clone(editor.active!.draft);
    await vi.advanceTimersByTimeAsync(650);
    expect(store.busy).toBe(false); expect(store.message).not.toContain("正在");
    expect(editor.active!.draft).toEqual(before);
    if (state === "FAILED") expect(store.error).toContain("没有足够清晰");
    else expect(store.message).toContain("取消");
  });

  it("treats an unsolicited polling AbortError as a retryable failure, not a permanent busy state", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    vi.mocked(objectSelectionApi.get).mockRejectedValue(new DOMException("request aborted", "AbortError"));
    const store = useObjectSelection(), before = clone(useEditor().active!.draft); await store.start();
    await vi.advanceTimersByTimeAsync(1950);
    expect(objectSelectionApi.get).toHaveBeenCalledTimes(3);
    expect(store.busy).toBe(false); expect(store.error).toBeTruthy();
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith("object-r42");
    expect(useEditor().active!.draft).toEqual(before);
  });

  it.each(["resolve", "reject"])("ignores a stale create %s while a newer task is active", async outcome => {
    const pending = deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.create).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(result("QUEUED", "new-job"));
    const store = useObjectSelection(), old = store.start();
    await store.cancel(); await store.start();
    const message = store.message;
    if (outcome === "resolve") pending.resolve(result("RUNNING"));
    else pending.reject(new Error("old create failed"));
    expect(await old).toBe(false);
    expect(store.job?.jobId).toBe("new-job"); expect(store.busy).toBe(true);
    expect(store.error).toBe(""); expect(store.message).toBe(message);
    if (outcome === "resolve") expect(api.cancel).toHaveBeenCalledExactlyOnceWith("object-r42");
  });

  it.each(["old-first", "new-first"])("does not cancel a deduplicated job when create replies arrive %s", async order => {
    const oldReply = deferred<ObjectSelectionJob>(), newReply = deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.create).mockReturnValueOnce(oldReply.promise).mockReturnValueOnce(newReply.promise);
    const store = useObjectSelection(), old = store.start();
    await store.cancel(); const next = store.start();
    if (order === "old-first") {
      oldReply.resolve(result("QUEUED")); await old;
      expect(api.cancel).not.toHaveBeenCalled();
      newReply.resolve(result("QUEUED")); await next;
    } else {
      newReply.resolve(result("QUEUED")); await next;
      oldReply.resolve(result("QUEUED")); await old;
    }
    expect(api.cancel).not.toHaveBeenCalled(); expect(store.busy).toBe(true);
    await vi.advanceTimersByTimeAsync(650);
    expect(useMasks().selected!.mask).toMatchObject({ points: refined });
    expect(store.busy).toBe(false);
  });

  it("preserves a shared pending job after a hole-only edit and applies its v2 result once", async () => {
    const masks = useMasks(), editor = useEditor(), store = useObjectSelection();
    const hole: [number, number][] = [[.45, .4], [.55, .4], [.55, .5], [.45, .5]];
    expect(masks.setPolygon(clone(rough), [clone(hole)])).toBe(true);
    const oldReply = deferred<ObjectSelectionJob>(), newReply = deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.create).mockReturnValueOnce(oldReply.promise).mockReturnValueOnce(newReply.promise);
    const old = store.start();
    const editedHole = clone(hole); editedHole[0] = [.44, .4];
    expect(masks.setPolygon(clone(rough), [editedHole])).toBe(true);
    expect(store.busy).toBe(false);
    const before = clone(editor.active!.draft), update = vi.spyOn(editor, "update");
    const next = store.start();
    expect(objectSelectionApi.create).toHaveBeenCalledTimes(2);
    expect(objectSelectionApi.create).toHaveBeenNthCalledWith(1, "p1", rough);
    expect(objectSelectionApi.create).toHaveBeenNthCalledWith(2, "p1", rough);
    oldReply.resolve(result("QUEUED")); expect(await old).toBe(false);
    expect(api.cancel).not.toHaveBeenCalled();
    expect(editor.active!.draft).toEqual(before); expect(update).not.toHaveBeenCalled();
    newReply.resolve(result("QUEUED")); expect(await next).toBe(false);
    expect(store.busy).toBe(true); expect(editor.active!.draft).toEqual(before);
    const succeeded = result();
    succeeded.selection = { ...succeeded.selection!, version: "grabcut-object-v2", holes: [clone(hole)], areaRatio: .095 };
    vi.mocked(objectSelectionApi.get).mockResolvedValue(succeeded);
    await vi.advanceTimersByTimeAsync(650);
    expect(masks.selected!.mask).toMatchObject({ version: 2, points: refined, holes: [hole] });
    expect(store.busy).toBe(false); expect(store.error).toBe("");
    expect(update).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1300);
    expect(objectSelectionApi.get).toHaveBeenCalledTimes(1);
    expect(objectSelectionApi.get).toHaveBeenCalledWith("p1", "object-r42", expect.any(AbortSignal));
    expect(api.cancel).not.toHaveBeenCalled(); expect(update).toHaveBeenCalledTimes(1);
    const applied = clone(editor.active!.draft);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(applied);
  });

  it.each(["failure", "different-job"])("cleans up a deferred job after a hole-only replacement ends with %s", async ending => {
    const masks = useMasks(), store = useObjectSelection();
    const hole: [number, number][] = [[.45, .4], [.55, .4], [.55, .5], [.45, .5]];
    expect(masks.setPolygon(clone(rough), [clone(hole)])).toBe(true);
    const oldReply = deferred<ObjectSelectionJob>(), newReply = deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.create).mockReturnValueOnce(oldReply.promise).mockReturnValueOnce(newReply.promise);
    const old = store.start();
    const editedHole = clone(hole); editedHole[0] = [.44, .4];
    expect(masks.setPolygon(clone(rough), [editedHole])).toBe(true);
    const before = clone(useEditor().active!.draft), next = store.start();
    oldReply.resolve(result("QUEUED")); expect(await old).toBe(false);
    expect(api.cancel).not.toHaveBeenCalled();
    if (ending === "failure") newReply.reject(new Error("new creation failed"));
    else newReply.resolve(result("QUEUED", "different-job"));
    expect(await next).toBe(false);
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith("object-r42");
    expect(useEditor().active!.draft).toEqual(before);
    expect(store.busy).toBe(ending === "different-job");
    if (ending === "different-job") expect(store.job?.jobId).toBe("different-job");
    else expect(store.error).toContain("new creation failed");
  });

  it.each(["failure", "cancel", "timeout", "different-job"])("cleans up a deferred stale creation after newer creation ends with %s", async ending => {
    const oldReply = deferred<ObjectSelectionJob>(), newReply = deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.create).mockReturnValueOnce(oldReply.promise).mockReturnValueOnce(newReply.promise);
    const store = useObjectSelection(), old = store.start();
    await store.cancel(); const next = store.start();
    oldReply.resolve(result("QUEUED")); await old;
    expect(api.cancel).not.toHaveBeenCalled();
    const before = clone(useEditor().active!.draft);
    if (ending === "failure") newReply.reject(new Error("new creation failed"));
    if (ending === "cancel") { await store.cancel(); newReply.resolve(result("CANCELLED")); }
    if (ending === "timeout") { await vi.advanceTimersByTimeAsync(90_000); newReply.resolve(result("CANCELLED")); }
    if (ending === "different-job") newReply.resolve(result("QUEUED", "different-job"));
    await next;
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith("object-r42");
    expect(useEditor().active!.draft).toEqual(before);
    expect(store.busy).toBe(ending === "different-job");
  });

  it.each(["resolve", "reject"])("ignores a stale cancellation %s while a newer task is active", async outcome => {
    vi.mocked(objectSelectionApi.create).mockResolvedValueOnce(result("QUEUED")).mockResolvedValueOnce(result("QUEUED", "new-job"));
    const pending = deferred<Job>(); vi.mocked(api.cancel).mockReturnValue(pending.promise);
    const store = useObjectSelection(); await store.start(); const cancelled = store.cancel();
    await store.start(); const message = store.message;
    if (outcome === "resolve") pending.resolve({} as Job); else pending.reject(new Error("old cancel failed"));
    await cancelled;
    expect(store.job?.jobId).toBe("new-job"); expect(store.busy).toBe(true);
    expect(store.error).toBe(""); expect(store.message).toBe(message);
  });

  it("reports cancellation failure without retaining progress or changing the draft", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    vi.mocked(api.cancel).mockRejectedValue(new Error("offline"));
    const store = useObjectSelection(), editor = useEditor(); await store.start();
    editor.color("exposureEv", .3); const before = clone(editor.active!.draft);
    await store.cancel();
    expect(store.busy).toBe(false); expect(store.canApply).toBe(true);
    expect(store.message).not.toContain("正在"); expect(store.error).toContain("offline");
    expect(editor.active!.draft).toEqual(before);
    await vi.advanceTimersByTimeAsync(1300); expect(objectSelectionApi.get).not.toHaveBeenCalled();
  });

  it("cancels a timed-out poll and leaves the user's newer draft untouched", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    const pending = deferred<ObjectSelectionJob>(); vi.mocked(objectSelectionApi.get).mockReturnValue(pending.promise);
    const store = useObjectSelection(), editor = useEditor(); await store.start();
    await vi.advanceTimersByTimeAsync(650); editor.color("exposureEv", .6);
    const before = clone(editor.active!.draft);
    await vi.advanceTimersByTimeAsync(90_000 - 650);
    expect(store.error).toContain("90 秒"); expect(store.busy).toBe(false);
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith("object-r42");
    pending.resolve(result()); await Promise.resolve();
    expect(editor.active!.draft).toEqual(before);
  });

  it("rejects a poll with a mismatched job ID without applying any points", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    vi.mocked(objectSelectionApi.get).mockResolvedValue(result("SUCCEEDED", "wrong-job"));
    const store = useObjectSelection(), before = clone(useEditor().active!.draft);
    await store.start(); await vi.advanceTimersByTimeAsync(650);
    expect(store.busy).toBe(false); expect(store.error).toContain("不匹配");
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith("object-r42");
    expect(useEditor().active!.draft).toEqual(before);
  });

  it("rejects an oversized restored polygon before submitting a job", async () => {
    const masks = useMasks(), store = useObjectSelection();
    if (masks.selected!.mask.kind === "POLYGON") masks.selected!.mask.points = Array.from({ length: 257 }, (_, i) => clone(rough[i % 4]!));
    expect(store.canApply).toBe(false); expect(await store.start()).toBe(false);
    expect(objectSelectionApi.create).not.toHaveBeenCalled();
  });

  it("preserves ordinary edits while applying exactly one undoable contour, with an honest legacy-result description", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    const editor = useEditor(), masks = useMasks(), store = useObjectSelection();
    await store.start(); editor.color("exposureEv", .4); masks.setLassoFeather(.04); masks.invertPolygon();
    const before = clone(editor.active!.draft), update = vi.spyOn(editor, "update");
    await vi.advanceTimersByTimeAsync(650);
    const applied = clone(editor.active!.draft);
    expect(update).toHaveBeenCalledTimes(1);
    expect(masks.selected!.mask).toMatchObject({ points: refined, feather: .04, inverted: true });
    expect(applied.colorNodes).toEqual(before.colorNodes);
    expect(store.message).toContain("外轮廓"); expect(store.message).toMatch(/孔洞|空洞/);
    expect(store.message).toContain("旧结果不提供新增空洞");
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(applied);
    await vi.advanceTimersByTimeAsync(1300);
    expect(objectSelectionApi.create).toHaveBeenCalledTimes(1);
    expect(objectSelectionApi.get).toHaveBeenCalledTimes(1);
    expect(api.cancel).not.toHaveBeenCalled();
  });

  it("does not invent an undo entry when the returned contour equals the current points", async () => {
    const same = result(); same.selection!.points = clone(rough);
    vi.mocked(objectSelectionApi.create).mockResolvedValue(same);
    const editor = useEditor(), before = clone(editor.active!.draft); editor.color("exposureEv", .4);
    expect(await useObjectSelection().start()).toBe(true);
    editor.undoDraft();
    expect(editor.active!.draft).toEqual(before);
    expect(useMasks().selected!.mask).toMatchObject({ points: rough });
  });
});
