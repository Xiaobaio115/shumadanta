import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import { faceLandmarksApi } from "../src/api/face-detection";
import type { FaceCandidate, FaceDetectionJob, Job, LocalRetouch } from "../src/api/types";
import { FACE_MODEL_SHA256 } from "../src/domain/face-detection";
import { FACE_CONTOURS, LANDMARK_MODEL_SHA256 } from "../src/domain/face-landmarks";
import { defaultRecipe, clone, recipeHash } from "../src/domain/recipe";
import { useBatchBeauty } from "../src/stores/batch-beauty";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import * as raster from "../src/services/beauty-raster";
import { photoFixture } from "./face-detection.fixture";
function candidate(id: string, x: number, y: number, width: number, height: number, confidence: number, left: [number, number], right: [number, number]): FaceCandidate {
  const cx = x + width / 2, cy = y + height * .42;
  const mesh: [number, number][] = Array.from({ length: 478 }, () => [cx, cy]);
  const ellipse = (ids: readonly number[], ex: number, ey: number, rx: number, ry: number) => ids.forEach((point, index) => {
    const angle = index / ids.length * 2 * Math.PI;
    mesh[point] = [ex + rx * Math.cos(angle), ey + ry * Math.sin(angle)];
  });
  ellipse(FACE_CONTOURS.oval, cx, cy, width * .45, height * .45);
  ellipse(FACE_CONTOURS.eyeLeft, cx - width * .18, y + height * .33, width * .05, height * .02);
  ellipse(FACE_CONTOURS.browLeft, cx - width * .18, y + height * .27, width * .06, height * .015);
  ellipse(FACE_CONTOURS.eyeRight, cx + width * .18, y + height * .33, width * .05, height * .02);
  ellipse(FACE_CONTOURS.browRight, cx + width * .18, y + height * .27, width * .06, height * .015);
  ellipse(FACE_CONTOURS.lips, cx, y + height * .62, width * .1, height * .03);
  mesh[205] = left; mesh[425] = right;
  return { id, x, y, width, height, confidence, mesh, landmarks: [[x + width * .32, y + height * .3], [x + width * .68, y + height * .3], [x + width * .5, y + height * .46], [x + width * .38, y + height * .58], [x + width * .62, y + height * .58]] };
}

let pinia: ReturnType<typeof createPinia>, saved: Map<string, string>;
const sourceHash = (id: string) => Number(id.slice(1) || 1).toString(16).padStart(64, "0");
function fixture(id: string) {
  const f = photoFixture(id); f.revision.recipe.source!.originalSha256 = sourceHash(id);
  f.revision.recipe.framing.crop = { x: .1, y: .1, width: .8, height: .8 };
  return f;
}
function result(id: string, count = 1): FaceDetectionJob {
  const offset = Number(id.slice(1)) * .005;
  return { jobId: "job-" + id, photoId: id, state: "SUCCEEDED", progress: 1, errorCode: null,
    detection: { version: "mediapipe-landmarks-v1", sourceSha256: sourceHash(id), modelSha256: LANDMARK_MODEL_SHA256, detectorModelSha256: FACE_MODEL_SHA256,
      width: 342, height: 512, detectorWidth: 342, detectorHeight: 512, truncated: false, skippedFaces: 0,
      faces: Array.from({length: count}, (_, i) => candidate("face-" + (i + 1), .1 + offset + i * .04, .1, .3, .4, .99 - i*.01, [.18 + offset + i*.04, .34], [.32 + offset + i*.04, .34])) } };
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
async function flushUntil(test: () => boolean) { for (let i = 0; i < 100 && !test(); i++) await setImmediate(); expect(test()).toBe(true); }
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia); saved = new Map();
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k) });
  const ws = useWorkspace(); ws.projectId = "project"; ws.mode = "studio";
  ws.capabilities = { tools: ["FACE_LANDMARKS", "FACE_PROTECTION", "SHARED_FACE_PROTECTION"].map(toolId => ({ toolId, availability: "READY", implementationState: "IMPLEMENTED", reason: "" })), worker: {} };
  vi.spyOn(api, "photo").mockImplementation(async id => clone(fixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(fixture(id).revision)] }));
  vi.spyOn(api, "save").mockRejectedValue(new Error("Batch must stay a draft"));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(api, "preview").mockImplementation(async id => ({ jobId: "preview-" + id, revisionId: id + "-r0", renderKey: "preview", previewQuality: "EXACT" }));
  vi.spyOn(api, "draft").mockImplementation(async (id, _v, basisId, _r, hash) => ({ jobId: "draft-" + id, revisionId: basisId, draftHash: hash, renderKey: "draft", previewQuality: "FAST" }));
  vi.spyOn(faceLandmarksApi, "create").mockImplementation(async id => result(id));
  vi.spyOn(faceLandmarksApi, "get").mockImplementation(async id => result(id));
  vi.spyOn(raster, "readBeautyRaster").mockResolvedValue(null);
  await useEditor().open("p1");
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
describe("R43 per-photo portrait batching", () => {
  it("processes twenty frozen originals with distinct face masks/IDs, preserves framing and active photo, and creates one undo per photo", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => "p" + (i + 1));
    vi.mocked(faceLandmarksApi.create).mockImplementation(async id => result(id, Number(id.slice(1)) % 2 + 1));
    const editor = useEditor(), ws = useWorkspace(), before = clone(editor.active!.draft), batch = useBatchBeauty();
    await batch.start(ids, "BALANCED", 60);
    expect(batch.current!.items.every(i => i.status === "APPLIED")).toBe(true);
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(20); expect(ws.photoId).toBe("p1"); expect(api.save).not.toHaveBeenCalled();
    const layerIds = new Set<string>(), instanceIds = new Set<string>();
    for (const item of batch.current!.items) {
      const doc = editor.documents[item.photoId]!;
      expect(doc.draft.source).toEqual(fixture(item.photoId).revision.recipe.source);
      expect(doc.draft.framing).toEqual(before.framing); expect(doc.draft.colorNodes).toEqual(before.colorNodes);
      for (const layer of doc.draft.localAdjustments as LocalRetouch[]) { expect(layer.params.amount).toBeCloseTo(.42 * .6); expect(layer.params.sharedProtection?.enabled).toBe(true); layerIds.add(layer.id); }
      for (const face of item.faces!) { expect(face.instanceId).toContain(item.photoId + ":" + sourceHash(item.photoId)); instanceIds.add(face.instanceId); }
      expect(saved.has("tart:draft:" + item.photoId)).toBe(true);
    }
    expect(layerIds.size).toBe(30); expect(instanceIds.size).toBe(30);
    expect(editor.documents.p1!.draft.localAdjustments[0]!.mask).not.toEqual(editor.documents.p2!.draft.localAdjustments[0]!.mask);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before); expect(editor.canUndoDraft).toBe(false);
    editor.redoDraft(); expect(editor.active!.draft.localAdjustments).toHaveLength(2);
    await editor.open("p2"); editor.undoDraft(); expect(editor.active!.draft.localAdjustments).toHaveLength(0);
  });
  it("freezes the original selection and every baseline before the first detection", async () => {
    const pending = deferred<FaceDetectionJob>(); vi.mocked(faceLandmarksApi.create).mockReturnValueOnce(pending.promise);
    const ids = ["p1", "p2"], batch = useBatchBeauty(); const task = batch.start(ids, "NATURAL", 70);
    await flushUntil(() => vi.mocked(faceLandmarksApi.create).mock.calls.length === 1);
    expect(useEditor().documents.p2).toBeDefined(); ids.push("p3"); useWorkspace().selection = ["p4"];
    vi.mocked(api.photo).mockImplementation(async id => { const f = fixture(id); if (id === "p2") f.photo.version = 2; return f.photo; });
    pending.resolve(result("p1")); await task;
    expect(batch.current!.items.map(i => i.photoId)).toEqual(["p1", "p2"]); expect(batch.current!.strength).toBe(70);
    expect(batch.current!.items.map(i => i.status)).toEqual(["APPLIED", "REVIEW"]);
    expect(useEditor().documents.p2!.dirty).toBe(false);
  });
  it("does not overwrite an existing draft or a draft created in another window", async () => {
    const editor = useEditor(); await editor.open("p2"); editor.color("exposureEv", 1); const before = clone(editor.active!.draft);
    await editor.open("p3", false); saved.set("tart:draft:p3", JSON.stringify({ changedByOtherWindow: true }));
    const batch = useBatchBeauty(); await batch.start(["p1", "p2", "p3"], "NATURAL", 100);
    expect(batch.current!.items.map(i => i.status)).toEqual(["APPLIED", "REVIEW", "REVIEW"]);
    expect(editor.documents.p2!.draft).toEqual(before); expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
  });
  it.each(["source", "model", "dimensions", "photo", "progress", "coarse", "unknown-state"])("rejects invalid %s detection identity", async kind => {
    const response = result("p1");
    if (kind === "source") response.detection!.sourceSha256 = sourceHash("p2");
    if (kind === "model") response.detection!.modelSha256 = "f".repeat(64);
    if (kind === "dimensions") response.detection!.width = 999;
    if (kind === "photo") response.photoId = "p2";
    if (kind === "progress") response.progress = NaN;
    if (kind === "coarse") response.detection!.version = "yunet-face-v1";
    if (kind === "unknown-state") (response as { state: string }).state = "INVALID";
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(response);
    const batch = useBatchBeauty(); await batch.start(["p1"], "NATURAL", 100);
    expect(batch.current!.items[0]!.status).toBe("REVIEW"); expect(useEditor().active!.dirty).toBe(false); expect(api.save).not.toHaveBeenCalled();
  });
  it.each(["no-face", "skipped", "truncated", "capacity"])("leaves %s photo wholly unchanged", async kind => {
    const response = result("p1", kind === "no-face" ? 0 : kind === "capacity" ? 9 : 1);
    if (kind === "skipped") response.detection!.skippedFaces = 1;
    if (kind === "truncated") { response.detection!.truncated = true; response.detection!.skippedFaces = 19; }
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(response);
    const batch = useBatchBeauty(); await batch.start(["p1"], "NATURAL", 100);
    expect(batch.current!.items[0]!.status).toBe("REVIEW"); expect(useEditor().active!.draft.localAdjustments).toHaveLength(0);
  });
  it("keeps a local edit that occurs while sampling is pending", async () => {
    const pending = deferred<null>(); vi.mocked(raster.readBeautyRaster).mockReturnValueOnce(pending.promise);
    const batch = useBatchBeauty(), task = batch.start(["p1"], "NATURAL", 100);
    await flushUntil(() => vi.mocked(raster.readBeautyRaster).mock.calls.length === 1);
    useEditor().color("exposureEv", .5); pending.resolve(null); await task;
    expect(batch.current!.items[0]!.status).toBe("REVIEW"); expect(useEditor().active!.draft.localAdjustments).toHaveLength(0);
    expect(useEditor().active!.draft.colorNodes[0]!.params.exposureEv).toBe(.5);
  });
  it("rejects a new server revision before commit", async () => {
    vi.mocked(raster.readBeautyRaster).mockImplementation(async () => { vi.mocked(api.photo).mockImplementation(async id => { const f = fixture(id); f.photo.currentRevisionId = "new-revision"; return f.photo; }); return null; });
    const batch = useBatchBeauty(); await batch.start(["p1"], "NATURAL", 100);
    expect(batch.current!.items[0]!.message).toContain("正式版本已变化"); expect(useEditor().active!.dirty).toBe(false);
  });
  it("finishes the current photo, stops subsequent work, and retries only the requested item", async () => {
    const pending = deferred<FaceDetectionJob>(); vi.mocked(faceLandmarksApi.create).mockReturnValueOnce(pending.promise);
    const batch = useBatchBeauty(), task = batch.start(["p1", "p2", "p3"], "POLISHED", 50);
    await flushUntil(() => vi.mocked(faceLandmarksApi.create).mock.calls.length === 1); batch.stop(); pending.resolve(result("p1")); await task;
    expect(batch.current!.items.map(i => i.status)).toEqual(["APPLIED", "REVIEW", "REVIEW"]);
    const before = clone(useEditor().documents.p1!.draft); await batch.retry("p2");
    expect(batch.current!.items.map(i => i.status)).toEqual(["APPLIED", "APPLIED", "REVIEW"]);
    expect(useEditor().documents.p1!.draft).toEqual(before); expect(faceLandmarksApi.create).toHaveBeenCalledTimes(2);
    expect((useEditor().documents.p2!.draft.localAdjustments[0] as LocalRetouch).params.amount).toBe(.58 * .5);
  });
  it("reports a per-item failure and continues the remaining targets", async () => {
    vi.mocked(faceLandmarksApi.create).mockImplementation(async id => { if (id === "p2") throw new Error("Worker disconnected"); return result(id); });
    const batch = useBatchBeauty(); await batch.start(["p1", "p2", "p3"], "NATURAL", 100);
    expect(batch.current!.items.map(i => i.status)).toEqual(["APPLIED", "REVIEW", "APPLIED"]);
  });
  it("waits for queued detection and validates the returned job ID", async () => {
    const queued = result("p1"); queued.state = "QUEUED"; queued.detection = null;
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(queued);
    vi.mocked(faceLandmarksApi.get).mockResolvedValue({ ...result("p1"), jobId: "wrong-job" });
    const batch = useBatchBeauty(), task = batch.start(["p1"], "NATURAL", 100);
    await flushUntil(() => batch.current?.items[0]?.jobId === "job-p1"); await vi.advanceTimersByTimeAsync(650); await task;
    expect(batch.current!.items[0]!.status).toBe("REVIEW"); expect(useEditor().active!.dirty).toBe(false);
  });
  it("does not write after the project changes during detection", async () => {
    const pending = deferred<FaceDetectionJob>(); vi.mocked(faceLandmarksApi.create).mockReturnValueOnce(pending.promise);
    const batch = useBatchBeauty(), task = batch.start(["p1"], "NATURAL", 100);
    await flushUntil(() => vi.mocked(faceLandmarksApi.create).mock.calls.length === 1); useWorkspace().projectId = "another";
    pending.resolve(result("p1")); await task; expect(useEditor().documents.p1!.dirty).toBe(false);
  });
  it("restores an interrupted receipt without auto-running or overwriting recoverable drafts", async () => {
    const batch = useBatchBeauty(); await batch.start(["p1"], "NATURAL", 100);
    const record = JSON.parse(saved.get("tart:batch-beauty:project")!); record.items[0].status = "DETECTING";
    saved.set("tart:batch-beauty:project", JSON.stringify(record)); disposePinia(pinia);
    pinia = createPinia(); setActivePinia(pinia); const ws = useWorkspace(); ws.projectId = "project"; ws.mode = "studio";
    const restored = useBatchBeauty(); expect(restored.current!.items[0]!.status).toBe("REVIEW"); expect(restored.running).toBe(false);
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1); expect(saved.has("tart:draft:p1")).toBe(true);
  });
  it("does not repeat applied items or stack on saved retouch layers", async () => {
    const batch = useBatchBeauty(); await batch.start(["p1"], "NATURAL", 100); await batch.retry("p1");
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
    const doc = useEditor().active!; doc.base = clone(doc.draft); doc.dirty = false; saved.delete("tart:draft:p1");
    await batch.start(["p1"], "BALANCED", 100); expect(batch.current!.items[0]!.message).toContain("已有柔肤选区"); expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
  });
  it("deduplicates targets and rejects unsupported range, mode or capabilities", async () => {
    const batch = useBatchBeauty(); await batch.start(["p1", "p1"], "NATURAL", 100); expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
    await batch.start(["p2"], "NATURAL", 0); expect(batch.error).toContain("1–100");
    useWorkspace().mode = "creative"; await batch.start(["p2"], "NATURAL", 100); expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
    useWorkspace().mode = "studio"; useWorkspace().capabilities = null; await batch.start(["p2"], "NATURAL", 100); expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
  });
  it.each(["create", "poll", "baseline"])('times out a stalled %s request and continues without late draft writes', async phase => {
    const pending = deferred<FaceDetectionJob>();
    let signal: AbortSignal | undefined;
    if (phase === "create") vi.mocked(faceLandmarksApi.create).mockImplementationOnce((_id, s) => { signal = s; return pending.promise; });
    if (phase === "poll") {
      const queued = result("p1"); queued.state = "QUEUED"; queued.detection = null;
      vi.mocked(faceLandmarksApi.create).mockResolvedValueOnce(queued);
      vi.mocked(faceLandmarksApi.get).mockImplementationOnce((_id, _job, s) => { signal = s; return pending.promise; });
    }
    if (phase === "baseline") vi.mocked(api.photo).mockImplementationOnce((_id, s) => { signal = s; return new Promise(() => {}); });
    const batch = useBatchBeauty(), task = batch.start(["p1", "p2"], "NATURAL", 100);
    if (phase === "poll") { await flushUntil(() => batch.current?.items[0]?.jobId === "job-p1"); await vi.advanceTimersByTimeAsync(600); }
    await flushUntil(() => !!signal); await vi.advanceTimersByTimeAsync(30001); await task;
    expect(signal!.aborted).toBe(true); expect(batch.running).toBe(false);
    expect(batch.current!.items.map(i => i.status)).toEqual(["REVIEW", "APPLIED"]);
    expect(batch.current!.items[0]!.message).toContain("超时");
    pending.resolve(result("p1")); await setImmediate();
    expect(useEditor().documents.p1!.dirty).toBe(false); expect(api.save).not.toHaveBeenCalled();
  });
  it('aborts a stalled background photo load without installing its late response', async () => {
    const pending = deferred<ReturnType<typeof fixture>["photo"]>();
    let signal: AbortSignal | undefined;
    vi.mocked(api.photo).mockImplementationOnce((_id, s) => { signal = s; return pending.promise; });
    const batch = useBatchBeauty(), task = batch.start(["p2", "p1"], "NATURAL", 100);
    await flushUntil(() => !!signal); await vi.advanceTimersByTimeAsync(30001); await task;
    expect(signal!.aborted).toBe(true); expect(batch.current!.items.map(i => i.status)).toEqual(["REVIEW", "APPLIED"]);
    pending.resolve(fixture("p2").photo); await setImmediate();
    expect(useEditor().documents.p2).toBeUndefined();
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
  });

});
