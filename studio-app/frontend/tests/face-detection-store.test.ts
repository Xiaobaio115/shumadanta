import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { nextTick } from "vue";
import { api } from "../src/api/client";
import { faceDetectionApi, faceLandmarksApi } from "../src/api/face-detection";
import type { FaceDetectionJob, Job } from "../src/api/types";
import { useFaceDetection } from "../src/stores/face-detection";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useMasks } from "../src/stores/masks";
import { useReshape } from "../src/stores/reshape";
import { useOverlays } from "../src/stores/overlays";
import { useUi } from "../src/stores/ui";
import { clone, recipeHash } from "../src/domain/recipe";
import { faceRetouchLayer } from "../src/domain/face-detection";
import { detection, faceJob, photoFixture } from "./face-detection.fixture";
let pinia: ReturnType<typeof createPinia>;
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  const storage = new Map<string,string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k,v), removeItem: (k: string) => storage.delete(k) });
  const ws = useWorkspace(); ws.projectId = "project"; ws.capabilities = { tools: [{ toolId: "FACE_PROTECTION", availability: "READY", implementationState: "IMPLEMENTED", reason: "" }, { toolId: "FACE_DETECT", availability: "READY", implementationState: "IMPLEMENTED", reason: "" }], worker: {} };
  vi.spyOn(api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(api, "draft").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "FAST" });
  vi.spyOn(api, "preview").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "EXACT" });
  vi.spyOn(faceDetectionApi, "latest").mockResolvedValue(null);
  vi.spyOn(faceLandmarksApi, "latest").mockResolvedValue(null);
  vi.spyOn(faceLandmarksApi, "create").mockResolvedValue(faceJob());
  vi.spyOn(faceLandmarksApi, "get").mockResolvedValue(faceJob());
  vi.spyOn(faceDetectionApi, "create").mockResolvedValue(faceJob());
  vi.spyOn(faceDetectionApi, "get").mockResolvedValue(faceJob());
  await useEditor().open("p1");
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
async function ready() { const faces = useFaceDetection(); await faces.start(); faces.previewReady = true; return faces; }
describe("R8 shared face detection lifecycle", () => {
  it("R9 rejects confirmation when protection capability disappears without changing the draft", async () => {
    const faces = await ready(); faces.toggle("face-1");
    const before = clone(useEditor().active!.draft);
    useWorkspace().capabilities!.tools = useWorkspace().capabilities!.tools.filter(t => t.toolId !== "FACE_PROTECTION");
    expect(faces.canCreate).toBe(false); expect(faces.createSelections()).toBe(false);
    expect(faces.error).toContain("五官保护暂不可用"); expect(useEditor().active!.draft).toEqual(before);
  });
  it("R9 rejects degenerate five points atomically across a multi-face selection", async () => {
    const faces = await ready(); faces.detection!.faces[1]!.landmarks[1] = [...faces.detection!.faces[1]!.landmarks[0]!];
    faces.toggle("face-1"); faces.toggle("face-2"); const before = clone(useEditor().active!.draft);
    expect(faces.createSelections()).toBe(false); expect(faces.error).toContain("距离异常");
    expect(useEditor().active!.draft).toEqual(before);
  });
  it("detection and multiselection never mutate the draft; creation is one undo entry", async () => {
    const editor = useEditor(), before = clone(editor.active!.draft), faces = await ready();
    faces.toggle("face-2"); faces.toggle("face-1");
    expect(editor.active!.draft).toEqual(before); expect(editor.canUndoDraft).toBe(false); expect(api.draft).not.toHaveBeenCalled();
    const update = vi.spyOn(editor, "update"); expect(faces.createSelections()).toBe(true); expect(update).toHaveBeenCalledTimes(1);
    expect(useMasks().layers).toHaveLength(2); expect(useMasks().editing).toBe(true); expect(useMasks().selected?.mask).toMatchObject({ kind: "PROTECTED_RADIAL", x1: .16, y1: .14 });
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before); expect(editor.canUndoDraft).toBe(false);
    editor.redoDraft(); expect(useMasks().layers).toHaveLength(2);
  });
  it("keeps candidates valid through unsaved crop and color changes", async () => {
    const faces = await ready(), editor = useEditor(); editor.color("exposureEv", .8); editor.crop({ x: .2, y: .1, width: .5, height: .7 }); editor.rotate();
    faces.toggle("face-1"); expect(faces.createSelections()).toBe(true);
    expect(useMasks().layers[0]!.mask).toMatchObject({ x1: .16, y1: .14, x2: .4, y2: .39 });
    expect(editor.active!.draft.framing.crop).toMatchObject({ x: .2, width: .5 });
  });
  it("rejects the whole selection at capacity and allows it after removing one layer", async () => {
    const editor = useEditor(); editor.update(r => { r.localAdjustments = Array.from({ length: 7 }, () => ({ ...faceRetouchLayer(detection().faces[0]!), enabled: false })); });
    const faces = await ready(); faces.toggle("face-1"); faces.toggle("face-2");
    const before = clone(editor.active!.draft); expect(faces.canCreate).toBe(false); expect(faces.createSelections()).toBe(false); expect(faces.error).toContain("剩余1层"); expect(editor.active!.draft).toEqual(before);
    editor.update(r => { r.localAdjustments.pop(); }); expect(faces.createSelections()).toBe(true); expect(useMasks().layers).toHaveLength(8);
  });
  it("rechecks capacity immediately before confirmation", async () => {
    const faces = await ready(); faces.toggle("face-1"); faces.toggle("face-2");
    useEditor().update(r => { r.localAdjustments = Array.from({ length: 7 }, () => faceRetouchLayer(detection().faces[0]!)); });
    expect(faces.createSelections()).toBe(false); expect(useMasks().layers).toHaveLength(7);
  });
  it.each(["photo", "project", "basis", "hash", "draft-source", "readonly", "reset", "document", "dimensions"])("ignores a late submit result after %s changes", async change => {
    const pending = deferred<FaceDetectionJob>(); vi.mocked(faceDetectionApi.create).mockReturnValue(pending.promise);
    const editor = useEditor(), ws = useWorkspace(), faces = useFaceDetection(), work = faces.start();
    if (change === "photo") await editor.open("p2");
    if (change === "project") ws.projectId = "other";
    if (change === "basis") editor.active!.basisId = "new-baseline";
    if (change === "hash") editor.active!.base.source!.originalSha256 = "1".repeat(64);
    if (change === "draft-source") editor.active!.draft.source!.photoId = "other";
    if (change === "readonly") editor.active!.busy = true;
    if (change === "reset") editor.baselineEpoch++;
    if (change === "document") editor.documents.p1 = clone(editor.active!);
    if (change === "dimensions") editor.active!.photo.width = 900;
    pending.resolve(faceJob()); await work;
    expect(faces.faces).toEqual([]); expect(faces.createSelections()).toBe(false); expect(useMasks().layers).toHaveLength(0);
  });
  it("invalidates candidates when restoring a dirty draft to the same formal revision", async () => {
    const editor = useEditor(); editor.color("exposureEv", .6); const faces = await ready(); faces.toggle("face-1");
    vi.spyOn(useUi(), "ask").mockResolvedValue("discard"); await editor.undo();
    expect(editor.active!.basisId).toBe("p1-r0"); expect(editor.baselineEpoch).toBe(1); expect(faces.faces).toHaveLength(0); expect(faces.createSelections()).toBe(false);
  });
  it("binds polling to its job ID and rejects an unrelated job response", async () => {
    vi.mocked(faceDetectionApi.create).mockResolvedValue(faceJob("QUEUED")); vi.mocked(faceDetectionApi.get).mockResolvedValue(faceJob("SUCCEEDED", "p1", "wrong-job"));
    const faces = await ready(); await vi.advanceTimersByTimeAsync(700);
    expect(faces.error).toContain("不匹配"); expect(faces.faces).toEqual([]);
  });
  it("cancels a pending POST by its eventual ID and ignores the returned result", async () => {
    const pending = deferred<FaceDetectionJob>(); vi.mocked(faceDetectionApi.create).mockReturnValue(pending.promise);
    const faces = useFaceDetection(), start = faces.start(), cancel = faces.cancel();
    expect(faces.cancelling).toBe(true); pending.resolve(faceJob("RUNNING")); await Promise.all([start, cancel]);
    expect(api.cancel).toHaveBeenCalledWith("faces-1"); expect(faces.faces).toEqual([]); expect(faces.busy).toBe(false);
    await vi.advanceTimersByTimeAsync(3000); expect(faceDetectionApi.get).not.toHaveBeenCalled(); expect(useEditor().active!.dirty).toBe(false);
  });
  it("cancels polling, ignores its late result, and preserves a newer request", async () => {
    const pending = deferred<FaceDetectionJob>(); vi.mocked(faceDetectionApi.create).mockResolvedValueOnce(faceJob("RUNNING")); vi.mocked(faceDetectionApi.get).mockReturnValueOnce(pending.promise);
    const faces = await ready(); await vi.advanceTimersByTimeAsync(700); await faces.cancel();
    await faces.start(); pending.resolve(faceJob("SUCCEEDED", "p1", "old-job")); await nextTick();
    expect(faces.error).toBe(""); expect(faces.faces).toHaveLength(2); expect(api.cancel).toHaveBeenCalledWith("faces-1");
  });
  it("retries transient polling errors without creating another job", async () => {
    vi.mocked(faceDetectionApi.create).mockResolvedValue(faceJob("RUNNING")); vi.mocked(faceDetectionApi.get).mockRejectedValueOnce(new Error("offline"));
    const faces = await ready(); await vi.advanceTimersByTimeAsync(700); expect(faces.error).toBe("offline");
    faces.resumePolling(); await nextTick(); expect(faces.faces).toHaveLength(2); expect(faceDetectionApi.create).toHaveBeenCalledTimes(1);
  });
  it("retries a failed task through jobs/retry then fetches its detection", async () => {
    vi.mocked(faceDetectionApi.create).mockResolvedValue(faceJob("FAILED")); const faces = await ready(); expect(faces.error).toContain("MODEL_MISSING");
    vi.spyOn(api, "retry").mockResolvedValue({ id: "retry-faces", photoId: "p1", state: "RUNNING", progress: 0 } as Job);
    vi.mocked(faceDetectionApi.get).mockResolvedValue(faceJob("SUCCEEDED", "p1", "retry-faces"));
    await faces.start(); expect(api.retry).toHaveBeenCalledWith("faces-1"); expect(faces.faces).toHaveLength(2); expect(faces.error).toBe("");
  });
  it("does not request detection without FACE_DETECT capability", async () => {
    useWorkspace().capabilities!.tools = []; const faces = useFaceDetection(); await faces.start(); expect(faceDetectionApi.create).not.toHaveBeenCalled(); expect(faces.available).toBe(false);
  });
  it("restores latest jobs on attach and aborts/stops polling on detach", async () => {
    vi.mocked(faceDetectionApi.latest).mockResolvedValue(faceJob("RUNNING")); const pending = deferred<FaceDetectionJob>(); vi.mocked(faceDetectionApi.get).mockReturnValue(pending.promise);
    const faces = useFaceDetection(); faces.attach(); await nextTick(); await vi.advanceTimersByTimeAsync(700);
    const signal = vi.mocked(faceDetectionApi.get).mock.calls[0]![2]; faces.detach(); expect(signal!.aborted).toBe(true);
    pending.resolve(faceJob()); await nextTick(); await vi.advanceTimersByTimeAsync(4000); expect(faceDetectionApi.get).toHaveBeenCalledTimes(1); expect(faces.faces).toEqual([]);
  });
  it("handles no record, empty faces and invalid hash honestly", async () => {
    const faces = useFaceDetection(); await faces.restoreLatest(); expect(faces.error).toBe("");
    const empty = faceJob(); empty.detection!.faces = []; vi.mocked(faceDetectionApi.create).mockResolvedValueOnce(empty); await faces.start(); expect(faces.message).toContain("未检测到人脸"); expect(faces.canCreate).toBe(false);
    const bad = faceJob(); bad.detection!.sourceSha256 = "f".repeat(64); vi.mocked(faceDetectionApi.create).mockResolvedValueOnce(bad); await faces.start(); expect(faces.error).toContain("原图不一致"); expect(faces.faces).toHaveLength(0);
  });
  it("keeps candidate, mask, crop, reshape and composition interactions exclusive", async () => {
    const faces = await ready(), editor = useEditor(), masks = useMasks(), reshape = useReshape(), overlays = useOverlays();
    masks.addRetouch("RADIAL"); expect(faces.reviewing).toBe(false); faces.showCandidates(); expect(masks.editing).toBe(false);
    editor.active!.cropEditing = true; expect(faces.reviewing).toBe(false); faces.showCandidates(); expect(editor.active!.cropEditing).toBe(false);
    reshape.start(); expect(faces.reviewing).toBe(false); faces.showCandidates(); expect(reshape.editing).toBe(false);
    overlays.add(); overlays.start(); expect(faces.reviewing).toBe(false); faces.showCandidates(); expect(overlays.editing).toBe(false);
    faces.toggle("face-1"); expect(faces.createSelections()).toBe(false); faces.previewReady = true; expect(faces.createSelections()).toBe(true);
  });
});

describe("R11 precision switching",()=>{
 it("isolates late basic results after switching to fine and does not touch the draft",async()=>{
   const pending=deferred<FaceDetectionJob>();vi.mocked(faceDetectionApi.create).mockReturnValue(pending.promise);
   const faces=useFaceDetection(),draft=clone(useEditor().active!.draft);const run=faces.start();
   faces.precision="FINE";await nextTick();pending.resolve(faceJob());await run;
   expect(faces.detection).toBeNull();expect(faces.job).toBeNull();expect(useEditor().active!.draft).toEqual(draft);
   expect(faceLandmarksApi.latest).toHaveBeenCalled();expect(faces.available).toBe(false);
 });
 it("requires the fine capability and rejects a basic result on the fine endpoint",async()=>{
   const faces=useFaceDetection();faces.precision="FINE";await nextTick();await faces.start();expect(faceLandmarksApi.create).not.toHaveBeenCalled();
   useWorkspace().capabilities!.tools.push({toolId:"FACE_LANDMARKS",availability:"READY",implementationState:"IMPLEMENTED",reason:""});
   await faces.start();expect(faceLandmarksApi.create).toHaveBeenCalled();expect(faces.error).toContain("算法不匹配");expect(faces.canCreate).toBe(false);
 });
});
