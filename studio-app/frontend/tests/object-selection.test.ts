import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import { objectSelectionApi } from "../src/api/object-selection";
import type { Job, ObjectSelectionJob } from "../src/api/types";
import { useObjectSelection } from "../src/stores/object-selection";
import { useEditor } from "../src/stores/editor";
import { useMasks } from "../src/stores/masks";
import { useWorkspace } from "../src/stores/workspace";
import { clone, recipeHash } from "../src/domain/recipe";
import { photoFixture, sourceSha256 } from "./face-detection.fixture";

let pinia: ReturnType<typeof createPinia>;
const points: [number, number][] = [[.4, .3], [.6, .3], [.7, .5], [.5, .7], [.3, .5]];
function result(state: ObjectSelectionJob["state"] = "SUCCEEDED"): ObjectSelectionJob {
  return { jobId: "object-1", photoId: "p1", state, progress: state === "SUCCEEDED" ? 1 : .2,
    errorCode: state === "FAILED" ? "OBJECT_NOT_FOUND" : null,
    selection: state === "SUCCEEDED" ? { version: "grabcut-object-v1", sourceSha256,
      width: 342, height: 512, points: clone(points), areaRatio: .1, iterations: 5, inputPointCount: 4 } : null };
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { resolve, promise };
}
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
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
  useMasks().addPolygon();
  useMasks().setPolygon([[.2, .2], [.8, .2], [.8, .8], [.2, .8]]);
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

describe("R15 object refinement lifecycle", () => {
  it("does not submit the placeholder of an unfinished lasso", async () => {
    useMasks().addPolygon(); const store = useObjectSelection();
    expect(store.canApply).toBe(false); expect(await store.start()).toBe(false);
    expect(objectSelectionApi.create).not.toHaveBeenCalled();
  });
  it("updates the selected polygon in one undoable draft edit", async () => {
    const editor = useEditor(), before = clone(editor.active!.draft), store = useObjectSelection();
    const update = vi.spyOn(editor, "update");
    expect(await store.start()).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);
    expect(useMasks().selected!.mask).toMatchObject({ points });
    expect(store.busy).toBe(false);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
  });
  it("keeps professional tools out of easy mode", async () => {
    useWorkspace().mode = "creative";
    const store = useObjectSelection();
    expect(store.canApply).toBe(false); expect(await store.start()).toBe(false);
    expect(objectSelectionApi.create).not.toHaveBeenCalled();
  });
  it("requires an explicit READY capability", async () => {
    useWorkspace().capabilities!.tools = [];
    const store = useObjectSelection();
    expect(store.canApply).toBe(false); expect(await store.start()).toBe(false);
    expect(objectSelectionApi.create).not.toHaveBeenCalled();
  });
  it.each(["layer", "photo", "basis", "mode", "points", "delete"])("ignores late creation after %s changes", async change => {
    const pending = deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.create).mockReturnValue(pending.promise);
    const store = useObjectSelection(), masks = useMasks(), editor = useEditor();
    const started = store.start();
    if (change === "layer") masks.addPolygon();
    if (change === "photo") useWorkspace().photoId = "p2";
    if (change === "basis") editor.active!.basisId = "changed";
    if (change === "mode") useWorkspace().mode = "creative";
    if (change === "points") masks.setPolygon([[.1, .1], [.5, .1], [.5, .5]]);
    if (change === "delete") editor.update(r => { r.localAdjustments = []; });
    const before = clone(editor.documents);
    pending.resolve(result()); expect(await started).toBe(false);
    expect(editor.documents).toEqual(before); expect(store.busy).toBe(false);
  });
  it("cancels a queued job whose create response arrived after switching layers", async () => {
    const pending = deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.create).mockReturnValue(pending.promise);
    const store = useObjectSelection(), started = store.start(); useMasks().addPolygon();
    pending.resolve(result("QUEUED")); await started;
    expect(api.cancel).toHaveBeenCalledWith("object-1"); expect(store.busy).toBe(false);
  });
  it("polls and applies a successful result", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    const store = useObjectSelection(); await store.start(); expect(store.busy).toBe(true);
    await vi.advanceTimersByTimeAsync(650);
    expect(store.busy).toBe(false); expect(useMasks().selected!.mask).toMatchObject({ points });
  });
  it("shows object-not-found without changing the draft", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("FAILED"));
    const before = clone(useEditor().active!.draft), store = useObjectSelection(); await store.start();
    expect(store.error).toContain("没有足够清晰"); expect(store.busy).toBe(false);
    expect(useEditor().active!.draft).toEqual(before);
  });
  it.each(["source", "point", "dimension", "job"])("rejects invalid %s in a result", async invalid => {
    const value = result();
    if (invalid === "source") value.selection!.sourceSha256 = "f".repeat(64);
    if (invalid === "point") value.selection!.points[0] = [NaN, .5];
    if (invalid === "dimension") value.selection!.width = 100;
    if (invalid === "job") value.photoId = "different";
    vi.mocked(objectSelectionApi.create).mockResolvedValue(value);
    const store = useObjectSelection(), before = clone(useEditor().active!.draft);
    expect(await store.start()).toBe(false); expect(store.error).toBeTruthy(); expect(store.busy).toBe(false);
    expect(useEditor().active!.draft).toEqual(before);
  });
  it("unlocks retry after three consecutive polling failures", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    vi.mocked(objectSelectionApi.get).mockRejectedValue(new Error("offline"));
    const store = useObjectSelection(); await store.start(); await vi.advanceTimersByTimeAsync(1950);
    expect(store.error).toBe("offline"); expect(store.busy).toBe(false); expect(store.canApply).toBe(true);
  });
  it("times out without applying a delayed result", async () => {
    const pending = deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.create).mockReturnValue(pending.promise);
    const store = useObjectSelection(), before = clone(useEditor().active!.draft), started = store.start();
    await vi.advanceTimersByTimeAsync(90000); expect(store.busy).toBe(false); expect(store.error).toContain("90 秒");
    pending.resolve(result()); await started; expect(useEditor().active!.draft).toEqual(before);
  });
  it("does not let an old cancel acknowledgement overwrite a newer task", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(result("QUEUED"));
    const pending = deferred<Job>(); vi.mocked(api.cancel).mockReturnValue(pending.promise);
    const store = useObjectSelection(); await store.start(); const cancelled = store.cancel();
    await store.start(); const message = store.message;
    pending.resolve({} as Job); await cancelled;
    expect(store.message).toBe(message); expect(store.busy).toBe(true);
  });
});

const hole: [number, number][] = [[.45,.4],[.55,.4],[.55,.5],[.45,.5]];
function resultV2(holes = [clone(hole)]): ObjectSelectionJob {
  const value = result();
  value.selection = { ...value.selection!, version: "grabcut-object-v2", holes, areaRatio: .1 - (holes.length ? .01 : 0) };
  return value;
}
describe("v2 object selection and hole retention", () => {
  it("applies all contours in one undoable edit and retains them in preview requests", async () => {
    const editor = useEditor(), masks = useMasks(), before = clone(editor.active!.draft);
    vi.mocked(objectSelectionApi.create).mockResolvedValue(resultV2());
    expect(await useObjectSelection().start()).toBe(true);
    expect(masks.selected!.mask).toMatchObject({version:2,points,holes:[hole]});
    const applied = clone(editor.active!.draft);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(applied);
    await recipeHash(editor.active!.draft); await setImmediate(); await vi.advanceTimersByTimeAsync(500);
    const calls = vi.mocked(api.draft).mock.calls; expect(calls.length).toBeGreaterThan(0);
    expect(calls[calls.length-1]![3].localAdjustments[0]!.mask).toMatchObject({version:2,holes:[hole]});
  });
  it("stores a successful v2 result with no holes as v1 for a new selection", async () => {
    vi.mocked(objectSelectionApi.create).mockResolvedValue(resultV2([]));
    expect(await useObjectSelection().start()).toBe(true);
    expect(useMasks().selected!.mask).toMatchObject({version:1,points});
    expect(Object.hasOwn(useMasks().selected!.mask,"holes")).toBe(false);
  });
  it.each([undefined, null, [], [hole]])("rejects malformed v2 geometry without applying any of it: %j", async holes => {
    const value = resultV2();
    // The empty-hole response still needs strict outer geometry validation.
    if (Array.isArray(holes) && holes.length === 0) value.selection!.points = [[.1,.1],[.9,.8],[.1,.8],[.8,.1],[.9,.2]];
    else if (Array.isArray(holes)) holes = [[[.1,.1],[.3,.1],[.3,.3],[.1,.3]]];
    (value.selection as any).holes = holes;
    vi.mocked(objectSelectionApi.create).mockResolvedValue(value);
    const before = clone(useEditor().active!.draft), store = useObjectSelection();
    expect(await store.start()).toBe(false); expect(store.error).not.toBe(""); expect(useEditor().active!.draft).toEqual(before);
  });
  it("retains holes through mode switching, feather, inversion, duplication and undo/redo", () => {
    const masks = useMasks(), editor = useEditor(), ws = useWorkspace();
    masks.setPolygon(points,[hole]); masks.setLassoFeather(.04); masks.invertPolygon();
    ws.mode = "creative";
    masks.change(layer => { if (layer.kind === "LOCAL_EXPOSURE") layer.exposureEv = .7; });
    expect(masks.selected!.mask).toMatchObject({version:2,holes:[hole],feather:.04,inverted:true});
    ws.mode = "studio"; masks.duplicate(); const applied = clone(editor.active!.draft);
    expect(applied.localAdjustments).toHaveLength(2);
    expect(applied.localAdjustments.map(l=>l.mask)).toEqual([applied.localAdjustments[0]!.mask,applied.localAdjustments[0]!.mask]);
    editor.undoDraft(); expect(editor.active!.draft.localAdjustments).toHaveLength(1);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(applied);
  });
  it("keeps holes when redrawing the outside and rejects an outside that cuts them off", () => {
    const masks = useMasks(), editor = useEditor(); masks.setPolygon(points,[hole]);
    const larger: [number,number][] = [[.15,.15],[.85,.15],[.85,.85],[.15,.85]];
    masks.editPolygon(); expect(masks.setPolygon(larger)).toBe(true);
    expect(masks.selected!.mask).toMatchObject({version:2,points:larger,holes:[hole]});
    const before = clone(editor.active!.draft); masks.editPolygon();
    expect(masks.setPolygon([[.1,.1],[.3,.1],[.3,.3],[.1,.3]])).toBe(false);
    expect(editor.active!.draft).toEqual(before); expect(masks.drawingLasso).toBe(true); expect(masks.message).toContain("空洞");
  });
  it("retains existing holes when reading a legacy refinement result", async () => {
    useMasks().setPolygon(points,[hole]);
    expect(await useObjectSelection().start()).toBe(true);
    expect(useMasks().selected!.mask).toMatchObject({version:2,holes:[hole]});
    expect(useObjectSelection().message).toContain("旧版");
  });
  it("does not silently fill existing holes with an empty-hole refinement result", async () => {
    useMasks().setPolygon(points,[hole]); const before = clone(useEditor().active!.draft);
    vi.mocked(objectSelectionApi.create).mockResolvedValue(resultV2([]));
    const store = useObjectSelection(); expect(await store.start()).toBe(false);
    expect(useEditor().active!.draft).toEqual(before); expect(store.error).toContain("原有空洞");
  });
  it("invalidates a delayed result when only a hole changes", async () => {
    const masks = useMasks(), editor = useEditor(); masks.setPolygon(points,[hole]);
    const pending = deferred<ObjectSelectionJob>(); vi.mocked(objectSelectionApi.create).mockReturnValue(pending.promise);
    const store = useObjectSelection(), started = store.start();
    const moved = hole.map(([x,y])=>[x+.01,y] as [number,number]); masks.setPolygon(points,[moved]);
    const before = clone(editor.active!.draft); pending.resolve(resultV2());
    expect(await started).toBe(false); expect(editor.active!.draft).toEqual(before); expect(store.busy).toBe(false);
  });
  it("explains excessive complexity without replacing the existing mask", async () => {
    useMasks().setPolygon(points,[hole]); const before = clone(useEditor().active!.draft);
    vi.mocked(objectSelectionApi.create).mockResolvedValue({...result("FAILED"), errorCode:"OBJECT_SELECTION_TOO_COMPLEX"});
    const store = useObjectSelection(); expect(await store.start()).toBe(false);
    expect(store.error).toContain("缩小圈选范围"); expect(store.error).toContain("不会自动把孔洞填上");
    expect(useEditor().active!.draft).toEqual(before);
  });
});
