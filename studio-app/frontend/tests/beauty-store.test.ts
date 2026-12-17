import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import * as sampling from "../src/domain/beauty-sampling";
import * as raster from "../src/services/beauty-raster";
import { api } from "../src/api/client";
import { faceDetectionApi, faceLandmarksApi } from "../src/api/face-detection";
import type { FaceCandidate, FaceDetection, FaceDetectionJob, Job, LocalRetouch } from "../src/api/types";
import { beautyPreset } from "../src/domain/beauty";
import { useFaceDetection } from "../src/stores/face-detection";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useMasks } from "../src/stores/masks";
import { clone, recipeHash } from "../src/domain/recipe";
import { FACE_MODEL_SHA256, faceRetouchLayer } from "../src/domain/face-detection";
import { FACE_CONTOURS, LANDMARK_MODEL_SHA256 } from "../src/domain/face-landmarks";
import { detection, photoFixture, sourceSha256 } from "./face-detection.fixture";
let pinia: ReturnType<typeof createPinia>;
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
const faces = () => [
  candidate("face-1", .1, .1, .3, .4, .98, [.18, .34], [.32, .34]),
  candidate("face-2", .55, .45, .25, .35, .93, [.62, .62], [.73, .62]),
];
function fineJob(list: FaceCandidate[]): FaceDetectionJob {
  const result: FaceDetection = { version: "mediapipe-landmarks-v1", sourceSha256, modelSha256: LANDMARK_MODEL_SHA256, detectorModelSha256: FACE_MODEL_SHA256, width: 342, height: 512, detectorWidth: 342, detectorHeight: 512, truncated: false, skippedFaces: 0, faces: list };
  return { jobId: "faces-fine", photoId: "p1", state: "SUCCEEDED", progress: 1, errorCode: null, detection: result };
}
function capacityFaces(count: number): FaceCandidate[] {
  return Array.from({ length: count }, (_, index) => {
    const x = .05 + (index % 3) * .3, y = .05 + Math.floor(index / 3) * .3;
    return candidate("face-" + (index + 1), x, y, .2, .25, .98 - index * .01, [x + .06, y + .14], [x + .14, y + .14]);
  });
}
async function run(level: "NATURAL" | "BALANCED" | "POLISHED") {
  const state = useFaceDetection();
  const pending = state.beautify(level);
  await vi.advanceTimersByTimeAsync(200);
  return pending;
}
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
  const ws = useWorkspace(); ws.projectId = "project";
  ws.capabilities = { tools: [
    { toolId: "FACE_LANDMARKS", availability: "READY", implementationState: "IMPLEMENTED", reason: "" },
    { toolId: "SHARED_FACE_PROTECTION", availability: "READY", implementationState: "IMPLEMENTED", reason: "" },
    { toolId: "FACE_PROTECTION", availability: "READY", implementationState: "IMPLEMENTED", reason: "" },
    { toolId: "FACE_DETECT", availability: "READY", implementationState: "IMPLEMENTED", reason: "" },
  ], worker: {} };
  vi.spyOn(api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api, "save").mockRejectedValue(new Error("Beauty must remain an unsaved draft"));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(api, "draft").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "FAST" });
  vi.spyOn(api, "preview").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "EXACT" });
  vi.spyOn(faceDetectionApi, "latest").mockResolvedValue(null);
  vi.spyOn(faceLandmarksApi, "latest").mockResolvedValue(null);
  vi.spyOn(faceDetectionApi, "create").mockResolvedValue(fineJob(faces()));
  vi.spyOn(faceDetectionApi, "get").mockResolvedValue(fineJob(faces()));
  vi.spyOn(faceLandmarksApi, "create").mockResolvedValue(fineJob(faces()));
  vi.spyOn(faceLandmarksApi, "get").mockResolvedValue(fineJob(faces()));
  vi.spyOn(raster, "readBeautyRaster").mockResolvedValue(null);
  await useEditor().open("p1");
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
describe("R13 one-click beauty store", () => {
  it("creates one protected retouch layer per face with an automatic cheek sample in one undo", async () => {
    const editor = useEditor(), masks = useMasks(), before = clone(editor.active!.draft);
    const result = await run("BALANCED");
    expect(result).toMatchObject({ ok: true, layers: 2, updated: false });
    expect(editor.canUndoDraft).toBe(true);
    expect(masks.layers).toHaveLength(2);
    const [first, second] = masks.layers as Extract<typeof masks.layers[number], { kind: "LOCAL_RETOUCH" }>[];
    expect(first!.mask.kind).toBe("PROTECTED_RADIAL");
    expect(first!.params).toMatchObject({ amount: .42, radius: .01, detailProtection: .7 });
    expect(first!.params.skinRange).toMatchObject({ enabled: true, sampleX: .18, sampleY: .34, tolerance: .09, softness: .5 });
    expect(second!.params.skinRange).toMatchObject({ sampleX: .62, sampleY: .62 });
    expect(useFaceDetection().message).toContain("2 张人脸");
    editor.undoDraft();
    expect(editor.active!.draft).toEqual(before);
    expect(editor.canUndoDraft).toBe(false);
    editor.redoDraft();
    expect(masks.layers).toHaveLength(2);
  });
  it("switches level in place instead of stacking duplicate layers", async () => {
    await run("NATURAL");
    const masks = useMasks(), ids = masks.layers.map(layer => layer.id);
    const created = vi.mocked(faceLandmarksApi.create).mock.calls.length;
    const result = await run("POLISHED");
    expect(result).toMatchObject({ ok: true, layers: 2, updated: true });
    expect(masks.layers.map(layer => layer.id)).toEqual(ids);
    expect(vi.mocked(faceLandmarksApi.create).mock.calls.length).toBe(created);
    const first = masks.layers[0] as Extract<typeof masks.layers[number], { kind: "LOCAL_RETOUCH" }>;
    expect(first.params.amount).toBe(.58);
    expect(first.params.radius).toBe(.012);
    expect(first.params.detailProtection).toBe(.58);
    expect(first.params.skinRange).toMatchObject({ tolerance: .11, softness: .45, sampleX: .18, sampleY: .34 });
  });
  it.each([
    { existing: 5, detected: 5 },
    { existing: 8, detected: 2 },
    { existing: 0, detected: 9 },
  ])("rejects the whole initial pass with $existing layers and $detected faces without changing draft, history, preview or sampling", async ({ existing, detected }) => {
    const job = fineJob(capacityFaces(detected));
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(job);
    vi.mocked(faceLandmarksApi.get).mockResolvedValue(job);
    const editor = useEditor(), state = useFaceDetection(), original = clone(editor.active!.draft);
    expect(editor.update(recipe => {
      recipe.localAdjustments = Array.from({ length: existing }, (_, index) => ({
        id: "existing-" + index, kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: 0,
        mask: { kind: "RADIAL", x1: .01, y1: .01, x2: .05, y2: .05, feather: .5, inverted: false },
      }));
      recipe.colorNodes[0]!.params.exposureEv = .1;
    })).toBe(true);
    expect(editor.update(recipe => { recipe.colorNodes[0]!.params.exposureEv = .2; })).toBe(true);
    const redoTarget = clone(editor.active!.draft);
    editor.undoDraft();
    await recipeHash(editor.active!.draft); await setImmediate();
    await vi.advanceTimersByTimeAsync(1000);
    const before = clone(editor.active!), draft = editor.active!.draft;
    expect(editor.canUndoDraft).toBe(true); expect(editor.canRedoDraft).toBe(true);
    const update = vi.spyOn(editor, "update"), sample = vi.spyOn(sampling, "representativeCheek");
    const draftCalls = vi.mocked(api.draft).mock.calls.length, previewCalls = vi.mocked(api.preview).mock.calls.length;

    expect(await run("POLISHED")).toEqual({ ok: false, layers: 0 });
    await setImmediate(); await vi.advanceTimersByTimeAsync(1000);
    expect(editor.active!.draft).toBe(draft);
    expect(editor.active).toEqual(before);
    expect(editor.canUndoDraft).toBe(true); expect(editor.canRedoDraft).toBe(true);
    expect(update).not.toHaveBeenCalled();
    expect(raster.readBeautyRaster).not.toHaveBeenCalled();
    expect(sample).not.toHaveBeenCalled();
    expect(state.beautySampling).toBe(false);
    expect(state.beautyState).toEqual({ tracked: false, total: 0, count: 0, level: null });
    expect(api.draft).toHaveBeenCalledTimes(draftCalls);
    expect(api.preview).toHaveBeenCalledTimes(previewCalls);
    expect(api.save).not.toHaveBeenCalled();
    expect(state.error).toContain("需要 " + detected + " 个图层");
    expect(state.error).toContain("剩余 " + (8 - existing) + " 个");
    expect(state.error).toContain("最多8个");
    expect(state.error).toContain("本次未修改照片");
    expect(state.error).toContain(detected > 8 ? "人脸数超过图层上限" : "请先释放足够图层");
    editor.redoDraft(); expect(editor.active!.draft).toEqual(redoTarget);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before.draft);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(original);
    expect(editor.canUndoDraft).toBe(false);
  });
  it("applies all five faces when exactly five slots remain, with one undo", async () => {
    const detected = capacityFaces(5), job = fineJob(detected);
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(job);
    vi.mocked(faceLandmarksApi.get).mockResolvedValue(job);
    const editor = useEditor(), masks = useMasks();
    expect(editor.update(recipe => {
      recipe.localAdjustments = Array.from({ length: 3 }, (_, index) => ({
        id: "existing-" + index, kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: 0,
        mask: { kind: "RADIAL", x1: .01, y1: .01, x2: .05, y2: .05, feather: .5, inverted: false },
      }));
    })).toBe(true);
    const before = clone(editor.active!.draft), update = vi.spyOn(editor, "update");

    expect(await run("POLISHED")).toMatchObject({ ok: true, layers: 5, updated: false });
    expect(update).toHaveBeenCalledTimes(1);
    expect(masks.layers).toHaveLength(8);
    expect(masks.layers.slice(0, 3)).toEqual(before.localAdjustments);
    const added = masks.layers.slice(3) as LocalRetouch[];
    expect(new Set(added.map(layer => layer.id)).size).toBe(5);
    expect(added.map(layer => layer.mask)).toEqual(detected.map(face => faceRetouchLayer(face).mask));
    expect(added.every(layer => layer.kind === "LOCAL_RETOUCH" && layer.params.sharedProtection?.enabled)).toBe(true);
    expect(raster.readBeautyRaster).toHaveBeenCalledTimes(1);
    expect(useFaceDetection().beautyState).toEqual({ tracked: true, total: 5, count: 5, level: "POLISHED" });
    expect(useFaceDetection().message).toContain("5 张人脸");
    expect(useFaceDetection().error).toBe("");
    expect(api.save).not.toHaveBeenCalled();
    const applied = clone(editor.active!.draft);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(applied);
  });
  it("does not touch the draft when no face is available", async () => {
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(fineJob([]));
    vi.mocked(faceLandmarksApi.get).mockResolvedValue(fineJob([]));
    const editor = useEditor(), before = clone(editor.active!.draft);
    const result = await run("NATURAL");
    expect(result).toMatchObject({ ok: false, layers: 0 });
    expect(editor.active!.draft).toEqual(before);
    expect(useFaceDetection().message).toContain("没有检测到可用人脸");
  });
  it("explains unusable side-profile candidates without modifying the draft", async () => {
    const job = fineJob([]); job.detection!.skippedFaces = 1;
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(job);
    vi.mocked(faceLandmarksApi.get).mockResolvedValue(job);
    const editor = useEditor(), before = clone(editor.active!.draft);
    expect(await run("NATURAL")).toMatchObject({ ok: false, layers: 0 });
    expect(editor.active!.draft).toEqual(before);
    expect(editor.canUndoDraft).toBe(false);
    expect(useFaceDetection().message).toContain("未取得可靠五官轮廓，本次未修改照片");
  });
  it.each([
    { mode: "creative" as const, truncated: false, skipped: 1 },
    { mode: "studio" as const, truncated: false, skipped: 1 },
    { mode: "creative" as const, truncated: true, skipped: 18 },
    { mode: "studio" as const, truncated: true, skipped: 18 },
  ])("rejects incomplete beauty in $mode (truncated=$truncated) before sampling or changing history", async ({ mode, truncated, skipped }) => {
    useWorkspace().mode = mode;
    const job = fineJob(faces());
    job.detection!.truncated = truncated; job.detection!.skippedFaces = skipped;
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(job);
    vi.mocked(faceLandmarksApi.get).mockResolvedValue(job);
    const editor = useEditor(), state = useFaceDetection();
    editor.update(recipe => { recipe.colorNodes[0]!.params.exposureEv = .1; });
    editor.update(recipe => { recipe.colorNodes[0]!.params.exposureEv = .2; });
    const redoTarget = clone(editor.active!.draft);
    editor.undoDraft();
    await recipeHash(editor.active!.draft); await setImmediate();
    await vi.advanceTimersByTimeAsync(1000);
    const before = clone(editor.active!), draft = editor.active!.draft;
    const update = vi.spyOn(editor, "update"), sample = vi.spyOn(sampling, "representativeCheek");
    const draftCalls = vi.mocked(api.draft).mock.calls.length, previewCalls = vi.mocked(api.preview).mock.calls.length;
    expect(editor.canUndoDraft).toBe(true); expect(editor.canRedoDraft).toBe(true);

    expect(await run("BALANCED")).toEqual({ ok: false, layers: 0 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.error).toContain("未完成定位的人脸");
    expect(state.error).toContain("本次未修改照片");
    expect(state.detection?.faces).toHaveLength(2);
    expect(editor.active!.draft).toBe(draft);
    expect(editor.active).toEqual(before);
    expect(editor.canUndoDraft).toBe(true); expect(editor.canRedoDraft).toBe(true);
    expect(update).not.toHaveBeenCalled();
    expect(raster.readBeautyRaster).not.toHaveBeenCalled();
    expect(sample).not.toHaveBeenCalled();
    expect(api.draft).toHaveBeenCalledTimes(draftCalls);
    expect(api.preview).toHaveBeenCalledTimes(previewCalls);
    expect(api.save).not.toHaveBeenCalled();
    expect(state.beautifying).toBe(false); expect(state.beautySampling).toBe(false);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(redoTarget);
  });
  it("allows a fresh complete detection after refusing incomplete beauty", async () => {
    const incomplete = fineJob(faces()); incomplete.detection!.skippedFaces = 1;
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(incomplete);
    vi.mocked(faceLandmarksApi.get).mockResolvedValue(incomplete);
    const editor = useEditor(), state = useFaceDetection(), before = clone(editor.active!.draft);
    expect(await run("NATURAL")).toEqual({ ok: false, layers: 0 });
    const complete = fineJob(faces());
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(complete);
    vi.mocked(faceLandmarksApi.get).mockResolvedValue(complete);
    await state.start(); await vi.advanceTimersByTimeAsync(200);
    expect(await run("NATURAL")).toEqual({ ok: true, layers: 2, updated: false });
    expect(state.error).toBe(""); expect(useMasks().layers).toHaveLength(2);
    expect(api.save).not.toHaveBeenCalled();
    const after = clone(editor.active!.draft);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    expect(editor.canUndoDraft).toBe(false);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(after);
  });
  it("refuses to guess when fine localization is missing", async () => {
    useWorkspace().capabilities!.tools = useWorkspace().capabilities!.tools.filter(tool => tool.toolId !== "FACE_LANDMARKS");
    const editor = useEditor(), before = clone(editor.active!.draft);
    const result = await run("NATURAL");
    expect(result).toMatchObject({ ok: false, layers: 0 });
    expect(faceLandmarksApi.create).not.toHaveBeenCalled();
    expect(useFaceDetection().error).toContain("精细人脸定位不可用");
    expect(editor.active!.draft).toEqual(before);
  });
  it("reuses an existing fine detection without submitting another job", async () => {
    const state = useFaceDetection();
    state.precision = "FINE";
    await vi.advanceTimersByTimeAsync(50);
    await state.start();
    await vi.advanceTimersByTimeAsync(50);
    const created = vi.mocked(faceLandmarksApi.create).mock.calls.length;
    const result = await run("NATURAL");
    expect(result).toMatchObject({ ok: true, layers: 2 });
    expect(vi.mocked(faceLandmarksApi.create).mock.calls.length).toBe(created);
  });
  it("does not beautify a new photo after switching during latest lookup", async () => {
    let resolve!: (value: FaceDetectionJob | null) => void;
    vi.mocked(faceLandmarksApi.latest).mockReturnValueOnce(new Promise(r => { resolve = r; }));
    const pending = useFaceDetection().beautify("NATURAL");
    await vi.advanceTimersByTimeAsync(50);
    await useEditor().open("p2");
    resolve(fineJob(faces())); await vi.advanceTimersByTimeAsync(200);
    expect(await pending).toMatchObject({ ok: false });
    expect(useMasks().layers).toHaveLength(0);
    expect(faceLandmarksApi.create).not.toHaveBeenCalled();
  });

  it("persists representative coordinates and keeps them when switching levels", async () => {
    const picker = vi.spyOn(sampling, "representativeCheek").mockImplementation(face => ({sample:{x:face.x+.12,y:face.y+.18},method:"consensus"}));
    await run("NATURAL");
    expect(useMasks().layers[0]).toMatchObject({params:{skinRange:{sampleX:.22,sampleY:.28}}});
    expect(useFaceDetection().beautySamplingMessage).toContain("多点颜色");
    expect(raster.readBeautyRaster).toHaveBeenCalledTimes(1);
    const before=clone(useMasks().layers);
    picker.mockImplementation(() => ({ sample: { x: .5, y: .5 }, method: "consensus" }));
    await run("POLISHED");
    expect(useMasks().layers[0]).toMatchObject({params:{skinRange:{sampleX:.22,sampleY:.28}}});
    expect(useMasks().layers[1]).toMatchObject({params:{skinRange:{sampleX:.67,sampleY:.63}}});
    expect(picker).toHaveBeenCalledTimes(2);
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
    expect(raster.readBeautyRaster).toHaveBeenCalledTimes(1);
    useEditor().undoDraft();expect(useMasks().layers).toEqual(before);
  });
  it("reports fallback when preview pixels cannot be read", async () => {
    await run("NATURAL");
    expect(useFaceDetection().beautySamplingMessage).toContain("使用几何取样位置");
    expect(useMasks().layers[0]).toMatchObject({params:{skinRange:{sampleX:.18,sampleY:.34}}});
  });
  it("aborts preview sampling and discards it when switching photos", async () => {
    let finish!: (v:null) => void;
    vi.mocked(raster.readBeautyRaster).mockImplementationOnce((_url, signal) => new Promise(resolve => {
      finish=resolve; signal.addEventListener("abort", () => resolve(null), {once:true});
    }));
    const pending=useFaceDetection().beautify("NATURAL");
    await vi.advanceTimersByTimeAsync(200);
    expect(useFaceDetection().beautySampling).toBe(true);
    await useEditor().open("p2");finish(null);
    expect(await pending).toMatchObject({ok:false});
    expect(vi.mocked(raster.readBeautyRaster).mock.calls[0]![1].aborted).toBe(true);
    expect(useMasks().layers).toHaveLength(0);
    expect(useFaceDetection().beautySamplingMessage).toBe("");
  });
  it("discards sampling if a parameter was edited during the image read", async () => {
    let finish!: (v:null) => void;
    vi.mocked(raster.readBeautyRaster).mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    const pending=useFaceDetection().beautify("NATURAL");await vi.advanceTimersByTimeAsync(200);
    useEditor().update(recipe=>{recipe.colorNodes[0]!.params.exposureEv=.5;});
    const before=clone(useEditor().active!.draft);finish(null);
    expect(await pending).toMatchObject({ok:false});expect(useEditor().active!.draft).toEqual(before);
    expect(useFaceDetection().error).toContain("草稿已变化");
  });

  it("samples clear cheek patches on overlapping faces while retaining insufficient-candidate fallback", async () => {
    const list = [
      candidate("face-1", .1, .1, .4, .6, .98, [.22, .46], [.38, .46]),
      candidate("face-2", .4, .1, .4, .6, .93, [.52, .46], [.68, .46]),
    ];
    const points: [number, number][] = [[.22, .46], [.20, .40], [.26, .40], [.20, .50], [.26, .50]];
    points.forEach((point, index) => { list[0]!.mesh![sampling.CHEEK_REGIONS[0][index]!] = point; });
    expect(sampling.overlappingBeautyFaces(list)).toEqual(new Set(["face-1", "face-2"]));
    const width = 400, height = 400, data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) data.set([170, 110, 80, 255], i);
    // The old geometry patch is fully occluded; the four other cheek patches are clear.
    for (let y = 181; y <= 187; y++) for (let x = 85; x <= 91; x++)
      data.set([20, 40, 180, 255], (y * width + x) * 4);
    const editor = useEditor(), job = fineJob(list);
    Object.assign(editor.active!.photo, { width, height });
    Object.assign(job.detection!, { width, height, detectorWidth: width, detectorHeight: height });
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(job);
    vi.mocked(raster.readBeautyRaster).mockResolvedValue({ width, height, data });
    const picker = vi.spyOn(sampling, "representativeCheek");

    expect(await run("NATURAL")).toMatchObject({ ok: true, layers: 2 });
    const layers = useMasks().layers as LocalRetouch[];
    expect(picker).toHaveBeenCalledTimes(2);
    expect(layers[0]!.params.skinRange).toMatchObject({ enabled: true, sampleX: .20, sampleY: .40 });
    // Face 2 has fewer than three distinct candidates, so its geometry sample survives.
    expect(layers[1]!.params.skinRange).toMatchObject({ enabled: true, sampleX: .52, sampleY: .46 });
    expect(layers.every(layer => layer.params.sharedProtection?.enabled)).toBe(true);
    expect(useFaceDetection().beautySamplingMessage).toContain("1 个已完成多点取色");
    expect(useFaceDetection().beautySamplingMessage).toContain("其余 1 个因取色信息不足使用几何取样位置");
  });

  it("reflects current level across undo and redo without a new edit", async () => {
    const state=useFaceDetection(),editor=useEditor();
    expect(state.beautyState).toEqual({tracked:false,total:0,count:0,level:null});
    await run("NATURAL");await run("POLISHED");
    expect(state.beautyState.level).toBe("POLISHED");
    editor.undoDraft();expect(state.beautyState.level).toBe("NATURAL");
    editor.redoDraft();expect(state.beautyState.level).toBe("POLISHED");
    expect(raster.readBeautyRaster).toHaveBeenCalledTimes(1);
  });
  it("clears the selected preset on full undo and restores it on redo", async () => {
    await run("BALANCED");const state=useFaceDetection(),editor=useEditor();
    editor.undoDraft();expect(state.beautyState).toEqual({tracked:true,total:2,count:0,level:null});
    editor.redoDraft();expect(state.beautyState).toEqual({tracked:true,total:2,count:2,level:"BALANCED"});
  });
  it("shows a custom state after manual edits and the surviving preset after partial deletion", async () => {
    await run("NATURAL");const state=useFaceDetection(),editor=useEditor();
    editor.update(r=>{const l=r.localAdjustments[0]!;if(l.kind==='LOCAL_RETOUCH')l.params.amount=.31;});
    expect(state.beautyState.level).toBeNull();
    editor.undoDraft();expect(state.beautyState.level).toBe("NATURAL");
    editor.update(r=>{r.localAdjustments.pop();});
    expect(state.beautyState).toEqual({tracked:true,total:2,count:1,level:"NATURAL"});
  });
  it("does not mark disabled layers or disabled skin ranges as a preset", async () => {
    await run("NATURAL");const state=useFaceDetection(),editor=useEditor();
    editor.update(r=>{r.localAdjustments[0]!.enabled=false;});expect(state.beautyState.level).toBeNull();
    editor.undoDraft();expect(state.beautyState.level).toBe("NATURAL");
    editor.update(r=>{const l=r.localAdjustments[0]!;if(l.kind==='LOCAL_RETOUCH')l.params.skinRange!.enabled=false;});
    expect(state.beautyState.level).toBeNull();
  });
  it("keeps preset strength on manual sampling and clears tracking on photo change", async () => {
    await run("NATURAL");const state=useFaceDetection(),editor=useEditor();
    editor.update(r=>{const l=r.localAdjustments[0]!;if(l.kind==='LOCAL_RETOUCH')l.params.skinRange!.sampleX=.2;});
    expect(state.beautyState.level).toBe("NATURAL");
    await editor.open("p2");expect(state.beautyState).toEqual({tracked:false,total:0,count:0,level:null});
  });

});

it("requires shared protection before starting detection and keeps the draft untouched", async () => {
  const ws=useWorkspace(),editor=useEditor(),state=useFaceDetection();
  ws.capabilities!.tools=ws.capabilities!.tools.filter(t=>t.toolId!=="SHARED_FACE_PROTECTION");
  const before=clone(editor.active!.draft);
  const picker = vi.spyOn(sampling, "representativeCheek");
  expect((await run("NATURAL")).ok).toBe(false);
  expect(state.error).toContain("多人五官保护");
  expect(editor.active!.draft).toEqual(before);
  expect(faceLandmarksApi.latest).not.toHaveBeenCalled();
  expect(faceLandmarksApi.create).not.toHaveBeenCalled();
  expect(raster.readBeautyRaster).not.toHaveBeenCalled();
  expect(picker).not.toHaveBeenCalled();
});
it("keeps the shared protection opt-in through level changes and undo", async () => {
  await run("NATURAL"); const editor=useEditor();
  const before=clone(editor.active!.draft);
  expect(before.localAdjustments.every(l=>l.kind==="LOCAL_RETOUCH"&&l.params.sharedProtection?.enabled)).toBe(true);
  await run("POLISHED");
  expect(editor.active!.draft.localAdjustments.every(l=>l.kind==="LOCAL_RETOUCH"&&l.params.sharedProtection?.enabled)).toBe(true);
  editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
});


describe("R39 surviving beauty pass", () => {
  it.each(["BALANCED", "POLISHED"] as const)("updates only surviving retouch layers to %s with one undo and no save", async level => {
    const editor = useEditor(), masks = useMasks(), state = useFaceDetection();
    const unrelated = faceRetouchLayer(faces()[0]!);
    expect(editor.update(recipe => { recipe.localAdjustments.push(unrelated); })).toBe(true);
    await run("NATURAL");
    const [survivorId, deletedId] = masks.layers.slice(1).map(layer => layer.id);
    expect(editor.update(recipe => {
      const survivor = recipe.localAdjustments.find(layer => layer.id === survivorId) as LocalRetouch;
      survivor.enabled = false;
      survivor.params.skinRange!.enabled = false;
      survivor.params.skinRange!.sampleX = .23;
      survivor.params.skinRange!.sampleY = .36;
      survivor.params.sharedProtection!.enabled = false;
      survivor.mask.inverted = true;
      if (survivor.mask.kind === "PROTECTED_RADIAL") {
        survivor.mask.feather = .37;
        survivor.mask.features[0]!.enabled = false;
      }
      const copied = clone(survivor); copied.id = "manual-copy";
      recipe.localAdjustments = [copied, survivor, recipe.localAdjustments[0]!, recipe.localAdjustments[2]!];
      recipe.colorNodes[0]!.params.exposureEv = .25;
    })).toBe(true);
    masks.removeById(deletedId!);
    const before = clone(editor.active!.draft), base = clone(editor.active!.base);
    const basisId = editor.active!.basisId, history = clone(editor.active!.history);
    const expected = clone(before), target = expected.localAdjustments.find(layer => layer.id === survivorId) as LocalRetouch;
    const preset = beautyPreset(level);
    Object.assign(target.params, { amount: preset.amount, radius: preset.radius, detailProtection: preset.detailProtection });
    Object.assign(target.params.skinRange!, { tolerance: preset.tolerance, softness: preset.softness });
    const update = vi.spyOn(editor, "update");
    const detectionCalls = vi.mocked(faceLandmarksApi.create).mock.calls.length;

    expect(await run(level)).toMatchObject({ ok: true, layers: 1, updated: true });
    expect(update).toHaveBeenCalledTimes(1);
    expect(editor.active!.draft).toEqual(expected);
    expect(masks.layers.some(layer => layer.id === deletedId)).toBe(false);
    expect(state.beautyState).toEqual({ tracked: true, total: 2, count: 1, level: null });
    expect(state.message).toContain("本次剩余 1 个柔肤选区");
    expect(state.message).not.toContain("创建");
    expect(raster.readBeautyRaster).toHaveBeenCalledTimes(1);
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(detectionCalls);
    expect(editor.active!.dirty).toBe(true);
    expect(editor.active!.base).toEqual(base);
    expect(editor.active!.basisId).toBe(basisId);
    expect(editor.active!.history).toEqual(history);
    expect(api.save).not.toHaveBeenCalled();
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(expected);
    await run(level);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    expect(api.save).not.toHaveBeenCalled();
  });

  it("reports the surviving preset and retains batch membership across deletion and undo/redo", async () => {
    await run("NATURAL");
    const editor = useEditor(), masks = useMasks(), state = useFaceDetection();
    const original = clone(editor.active!.draft), deletedId = masks.layers[1]!.id;
    masks.removeById(deletedId);
    const remaining = clone(editor.active!.draft);
    expect(state.beautyState).toEqual({ tracked: true, total: 2, count: 1, level: "NATURAL" });
    await run("POLISHED"); const polished = clone(editor.active!.draft);
    await run("BALANCED"); const balanced = clone(editor.active!.draft);
    expect(state.beautyState).toEqual({ tracked: true, total: 2, count: 1, level: "BALANCED" });
    editor.undoDraft(); expect(editor.active!.draft).toEqual(polished);
    expect(state.beautyState.level).toBe("POLISHED");
    editor.undoDraft(); expect(editor.active!.draft).toEqual(remaining);
    expect(state.beautyState.level).toBe("NATURAL");
    editor.undoDraft(); expect(editor.active!.draft).toEqual(original);
    expect(state.beautyState).toEqual({ tracked: true, total: 2, count: 2, level: "NATURAL" });
    editor.redoDraft(); expect(editor.active!.draft).toEqual(remaining);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(polished);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(balanced);
    expect(raster.readBeautyRaster).toHaveBeenCalledTimes(1);
    expect(api.save).not.toHaveBeenCalled();
  });

  it("does not count or overwrite a tracked id whose kind has changed", async () => {
    await run("NATURAL");
    const editor = useEditor(), state = useFaceDetection();
    expect(editor.update(recipe => {
      const layer = recipe.localAdjustments[0]!;
      recipe.localAdjustments[0] = { id: layer.id, kind: "LOCAL_EXPOSURE", version: 1, enabled: false, mask: clone(layer.mask), exposureEv: .75 };
    })).toBe(true);
    const before = clone(editor.active!.draft), converted = clone(before.localAdjustments[0]);
    expect(state.beautyState).toEqual({ tracked: true, total: 2, count: 1, level: "NATURAL" });
    expect(await run("POLISHED")).toMatchObject({ ok: true, layers: 1, updated: true });
    expect(editor.active!.draft.localAdjustments).toHaveLength(2);
    expect(editor.active!.draft.localAdjustments[0]).toEqual(converted);
    expect(editor.active!.draft.localAdjustments[1]).toMatchObject({ id: before.localAdjustments[1]!.id, params: { amount: .58 } });
    expect(state.beautyState).toEqual({ tracked: true, total: 2, count: 1, level: "POLISHED" });
    expect(raster.readBeautyRaster).toHaveBeenCalledTimes(1);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    expect(api.save).not.toHaveBeenCalled();
  });

  it("updates a surviving pass even when unrelated layers fill the eight-layer budget", async () => {
    await run("NATURAL");
    const editor = useEditor(), masks = useMasks();
    masks.removeById(masks.layers[1]!.id);
    expect(editor.update(recipe => { recipe.localAdjustments.push(...Array.from({ length: 7 }, () => faceRetouchLayer(faces()[0]!))); })).toBe(true);
    const before = clone(editor.active!.draft);
    expect(await run("POLISHED")).toMatchObject({ ok: true, layers: 1, updated: true });
    expect(masks.layers).toHaveLength(8);
    expect(masks.layers.slice(1)).toEqual(before.localAdjustments.slice(1));
    expect(masks.layers[0]).toMatchObject({ id: before.localAdjustments[0]!.id, params: { amount: .58 } });
    expect(useFaceDetection().error).toBe("");
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    expect(api.save).not.toHaveBeenCalled();
  });

  it("does not recreate a skin range manually removed from the remaining layer", async () => {
    await run("NATURAL");
    const editor = useEditor(), masks = useMasks();
    masks.removeById(masks.layers[1]!.id);
    expect(editor.update(recipe => { delete (recipe.localAdjustments[0] as LocalRetouch).params.skinRange; })).toBe(true);
    const before = clone(editor.active!.draft);
    expect(await run("POLISHED")).toMatchObject({ ok: true, layers: 1, updated: true });
    expect((masks.layers[0] as LocalRetouch).params.skinRange).toBeUndefined();
    expect(useFaceDetection().beautyState.level).toBeNull();
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
  });

  it.each([0, 1])("recounts sampling for surviving layers after deleting face %s and restores it on undo", async deletedIndex => {
    vi.spyOn(sampling, "representativeCheek").mockImplementation(face => ({ sample: { x: face.x + .12, y: face.y + .18 }, method: face.id === "face-1" ? "consensus" : "geometry" }));
    await run("NATURAL");
    const masks = useMasks(), state = useFaceDetection(), editor = useEditor();
    const initialMessage = state.beautySamplingMessage;
    masks.removeById(masks.layers[deletedIndex]!.id);
    const remainingMessage = state.beautySamplingMessage;
    expect(remainingMessage).toContain("当前 1 个柔肤选区");
    if (deletedIndex === 0) {
      expect(remainingMessage).toContain("0 个已完成多点取色");
      expect(remainingMessage).toContain("其余 1 个");
    } else {
      expect(remainingMessage).toContain("多点颜色");
      expect(remainingMessage).not.toContain("几何取样位置");
    }
    await run("POLISHED"); expect(state.beautySamplingMessage).toBe(remainingMessage);
    editor.undoDraft(); expect(state.beautySamplingMessage).toBe(remainingMessage);
    editor.undoDraft(); expect(state.beautySamplingMessage).toBe(initialMessage);
    editor.redoDraft(); expect(state.beautySamplingMessage).toBe(remainingMessage);
    expect(sampling.representativeCheek).toHaveBeenCalledTimes(2);
  });

  it("keeps delete-all undo/redo truthful and recreates a fresh pass in one undo without saving", async () => {
    const editor = useEditor(), masks = useMasks(), state = useFaceDetection();
    const unrelated = faceRetouchLayer(faces()[0]!);
    editor.update(recipe => { recipe.localAdjustments.push(unrelated); });
    await run("NATURAL");
    const oldIds = masks.layers.slice(1).map(layer => layer.id);
    for (const id of oldIds) masks.removeById(id);
    const deleted = clone(editor.active!.draft);
    expect(state.beautyState).toEqual({ tracked: true, total: 2, count: 0, level: null });
    expect(state.beautySamplingMessage).toBe("");
    editor.undoDraft(); expect(state.beautyState).toMatchObject({ total: 2, count: 1, level: "NATURAL" });
    editor.redoDraft(); expect(editor.active!.draft).toEqual(deleted);
    expect(await run("BALANCED")).toMatchObject({ ok: true, layers: 2, updated: false });
    const recreated = clone(editor.active!.draft), newIds = masks.layers.slice(1).map(layer => layer.id);
    expect(newIds).toHaveLength(2);
    expect(newIds.every(id => !oldIds.includes(id))).toBe(true);
    expect(masks.layers[0]).toEqual(unrelated);
    expect(state.beautyState).toEqual({ tracked: true, total: 2, count: 2, level: "BALANCED" });
    expect(raster.readBeautyRaster).toHaveBeenCalledTimes(2);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(deleted);
    expect(state.beautyState).toEqual({ tracked: true, total: 2, count: 0, level: null });
    expect(state.beautySamplingMessage).toBe("");
    editor.redoDraft(); expect(editor.active!.draft).toEqual(recreated);
    expect(state.beautyState.level).toBe("BALANCED");
    expect(api.save).not.toHaveBeenCalled();
  });

  it("can recreate after undoing the entire creation, then undo/redo that new pass", async () => {
    const editor = useEditor(), state = useFaceDetection(), empty = clone(editor.active!.draft);
    await run("NATURAL"); const oldIds = editor.active!.draft.localAdjustments.map(layer => layer.id);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(empty);
    expect(await run("POLISHED")).toMatchObject({ ok: true, layers: 2, updated: false });
    const recreated = clone(editor.active!.draft);
    expect(recreated.localAdjustments.every(layer => !oldIds.includes(layer.id))).toBe(true);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(empty);
    expect(editor.canUndoDraft).toBe(false);
    expect(state.beautyState.count).toBe(0);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(recreated);
    expect(state.beautyState.level).toBe("POLISHED");
    expect(api.save).not.toHaveBeenCalled();
  });
});


describe("R39 beauty pass and detection lifecycle", () => {
  it.each(["detach/attach", "restoreLatest", "start", "cancel", "precision", "temporary busy"] as const)("retains the current draft pass through %s", async action => {
    await run("NATURAL");
    const editor = useEditor(), state = useFaceDetection(), masks = useMasks();
    masks.removeById(masks.layers[1]!.id);
    const before = clone(editor.active!.draft), samplingMessage = state.beautySamplingMessage;
    if (action === "detach/attach") {
      state.attach(); await vi.advanceTimersByTimeAsync(50);
      state.detach();
      expect(state.beautyState.count).toBe(1);
      state.attach(); await vi.advanceTimersByTimeAsync(50);
    } else if (action === "precision") {
      state.precision = "BASIC"; await vi.advanceTimersByTimeAsync(50);
    } else if (action === "temporary busy") {
      editor.active!.busy = true; editor.active!.busy = false;
    } else {
      await state[action]();
    }
    expect(state.beautyState).toEqual({ tracked: true, total: 2, count: 1, level: "NATURAL" });
    expect(state.beautySamplingMessage).toBe(samplingMessage);
    expect(editor.active!.draft).toEqual(before);
    const createCalls = vi.mocked(faceLandmarksApi.create).mock.calls.length;
    expect(await run("POLISHED")).toMatchObject({ ok: true, layers: 1, updated: true });
    expect(masks.layers.map(layer => layer.id)).toEqual(before.localAdjustments.map(layer => layer.id));
    expect(raster.readBeautyRaster).toHaveBeenCalledTimes(1);
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(createCalls);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    expect(api.save).not.toHaveBeenCalled();
  });

  it("still cancels a pending detection by its eventual id without losing the pass", async () => {
    await run("NATURAL");
    const state = useFaceDetection(), editor = useEditor(), before = clone(editor.active!.draft);
    let finish!: (job: FaceDetectionJob) => void;
    vi.mocked(faceLandmarksApi.create).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const started = state.start(), cancelled = state.cancel();
    finish({ ...fineJob(faces()), jobId: "pending-fine" });
    await Promise.all([started, cancelled]);
    expect(api.cancel).toHaveBeenCalledWith("pending-fine");
    expect(state.detection).toBeNull();
    expect(state.busy).toBe(false);
    expect(state.beautyState).toMatchObject({ count: 2, level: "NATURAL" });
    expect(await run("POLISHED")).toMatchObject({ ok: true, layers: 2, updated: true });
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
  });

  it("aborts detached requests and ignores late results while retaining the pass", async () => {
    await run("NATURAL");
    const state = useFaceDetection();
    let finish!: (job: FaceDetectionJob | null) => void;
    vi.mocked(faceLandmarksApi.latest).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    state.attach();
    const signal = vi.mocked(faceLandmarksApi.latest).mock.calls.at(-1)![1]!;
    state.detach(); expect(signal.aborted).toBe(true);
    finish(fineJob(faces())); await vi.advanceTimersByTimeAsync(50);
    expect(state.job).toBeNull(); expect(state.detection).toBeNull();
    expect(state.beautyState).toMatchObject({ count: 2, level: "NATURAL" });
    expect(await run("POLISHED")).toMatchObject({ ok: true, layers: 2, updated: true });
  });

  it("does not commit in-flight sampling after detaching", async () => {
    let finish!: (value: null) => void;
    vi.mocked(raster.readBeautyRaster).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const state = useFaceDetection(), editor = useEditor(), before = clone(editor.active!.draft);
    const pending = state.beautify("NATURAL"); await vi.advanceTimersByTimeAsync(200);
    state.detach();
    expect(vi.mocked(raster.readBeautyRaster).mock.calls[0]![1].aborted).toBe(true);
    finish(null);
    expect(await pending).toMatchObject({ ok: false });
    expect(editor.active!.draft).toEqual(before);
    expect(state.beautyState.tracked).toBe(false);
  });

  it("clears tracking on photo changes even while detached and does not adopt old layers on return", async () => {
    await run("NATURAL");
    const state = useFaceDetection(), editor = useEditor(), original = clone(editor.active!.draft);
    state.detach(); await editor.open("p2");
    expect(state.beautyState.tracked).toBe(false);
    expect(state.beautySamplingMessage).toBe("");
    await editor.open("p1");
    expect(state.beautyState.tracked).toBe(false);
    expect(await run("POLISHED")).toMatchObject({ ok: true, layers: 2, updated: false });
    expect(editor.active!.draft.localAdjustments.slice(0, 2)).toEqual(original.localAdjustments);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(original);
  });

  it.each(["basis id", "base recipe", "baseline epoch", "document"] as const)("clears ownership when the %s changes on the same photo", async boundary => {
    await run("NATURAL");
    const state = useFaceDetection(), editor = useEditor(), before = clone(editor.active!.draft);
    if (boundary === "basis id") editor.active!.basisId = "p1-new-basis";
    else if (boundary === "base recipe") editor.active!.base = clone(editor.active!.base);
    else if (boundary === "baseline epoch") editor.baselineEpoch++;
    else editor.documents.p1 = { ...editor.active! };
    expect(state.beautyState).toEqual({ tracked: false, total: 0, count: 0, level: null });
    expect(state.beautySamplingMessage).toBe("");
    expect(await run("BALANCED")).toMatchObject({ ok: true, layers: 2, updated: false });
    expect(editor.active!.draft.localAdjustments.slice(0, 2)).toEqual(before.localAdjustments);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    expect(api.save).not.toHaveBeenCalled();
  });

  it("clears the pass on store disposal", async () => {
    await run("NATURAL");
    const state = useFaceDetection(), before = clone(useEditor().active!.draft);
    state.$dispose();
    expect(state.beautyState).toEqual({ tracked: false, total: 0, count: 0, level: null });
    expect(state.beautySamplingMessage).toBe("");
    expect(useEditor().active!.draft).toEqual(before);
  });
});


describe("R48 beauty feedback recovery", () => {
  it.each(["creative", "studio"] as const)("keeps %s retry detection separate from applying beauty and preserves undo/redo", async mode => {
    useWorkspace().mode = mode;
    const state = useFaceDetection(), editor = useEditor();
    const incomplete = fineJob(faces()); incomplete.detection!.skippedFaces = 1;
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(incomplete);
    editor.update(recipe => { recipe.colorNodes[0]!.params.exposureEv = .1; });
    editor.update(recipe => { recipe.colorNodes[0]!.params.exposureEv = .2; });
    const redoTarget = clone(editor.active!.draft); editor.undoDraft();
    const before = clone(editor.active!.draft), update = vi.spyOn(editor, "update");
    expect(await run("NATURAL")).toMatchObject({ ok: false });
    expect(state.errorSource).toBe("beauty");
    const previousCalls = vi.mocked(faceLandmarksApi.create).mock.calls.length;
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(fineJob(faces()));
    const retry = state.retryBeautyDetection(); await vi.advanceTimersByTimeAsync(200);
    expect(await retry).toBe(true);
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(previousCalls + 1);
    expect(state.error).toBe(""); expect(state.beautyRetrying).toBe(false);
    expect(state.beautyRetryMessage).toContain("照片尚未修改");
    expect(editor.active!.draft).toEqual(before);
    expect(editor.canUndoDraft).toBe(true); expect(editor.canRedoDraft).toBe(true);
    expect(update).not.toHaveBeenCalled(); expect(raster.readBeautyRaster).not.toHaveBeenCalled();
    expect(api.save).not.toHaveBeenCalled();
    editor.redoDraft(); expect(editor.active!.draft).toEqual(redoTarget); editor.undoDraft();
    expect(await run("NATURAL")).toMatchObject({ ok: true, layers: 2 });
    expect(state.beautyRetryMessage).toBe("");
  });
  it("retains beauty ownership when fresh detection is still incomplete", async () => {
    const incomplete = fineJob(faces()); incomplete.detection!.skippedFaces = 1;
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(incomplete);
    const state = useFaceDetection(), before = clone(useEditor().active!.draft);
    expect(await run("NATURAL")).toMatchObject({ ok: false });
    const retry = state.retryBeautyDetection(); await vi.advanceTimersByTimeAsync(200);
    expect(await retry).toBe(false);
    expect(state.errorSource).toBe("beauty"); expect(state.error).toContain("未完成定位");
    expect(state.beautyRetryMessage).toBe(""); expect(useEditor().active!.draft).toEqual(before);
    expect(raster.readBeautyRaster).not.toHaveBeenCalled();
  });
  it("reports retry network failure beside beauty, then routes an explicit manual detection failure to detection", async () => {
    const state = useFaceDetection();
    vi.mocked(faceLandmarksApi.create).mockRejectedValue(new Error("local detector offline"));
    const retry = state.retryBeautyDetection(); await vi.advanceTimersByTimeAsync(200);
    expect(await retry).toBe(false);
    expect(state.errorSource).toBe("beauty"); expect(state.error).toBe("local detector offline");
    await state.start();
    expect(state.errorSource).toBe("detection"); expect(state.error).toBe("local detector offline");
    expect(state.beautyRetryMessage).toBe("");
  });
  it("keeps a failed beauty polling query beside beauty after the action has returned", async () => {
    const state = useFaceDetection(), queued = { ...fineJob(faces()), state: "RUNNING" as const, progress: .2, detection: null };
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(queued);
    vi.mocked(faceLandmarksApi.get).mockRejectedValue(new Error("query unavailable"));
    const pending = state.beautify("NATURAL"); await vi.advanceTimersByTimeAsync(1500);
    expect(await pending).toMatchObject({ ok: false });
    expect(state.errorSource).toBe("beauty");
    state.resumePolling(); await vi.advanceTimersByTimeAsync(10);
    expect(state.errorSource).toBe("beauty"); expect(state.error).toBe("query unavailable");
  });
  it("does not show successful retry feedback or alter the next photo when a request arrives late", async () => {
    const state = useFaceDetection(), editor = useEditor();
    let resolve!: (value: FaceDetectionJob) => void;
    vi.mocked(faceLandmarksApi.create).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const retry = state.retryBeautyDetection(); await vi.advanceTimersByTimeAsync(200);
    expect(state.beautyRetrying).toBe(true);
    await editor.open("p2"); const before = clone(editor.active!.draft);
    resolve(fineJob(faces())); await vi.advanceTimersByTimeAsync(200);
    expect(await retry).toBe(false);
    expect(state.beautyRetrying).toBe(false); expect(state.beautyRetryMessage).toBe(""); expect(state.error).toBe("");
    expect(editor.active!.draft).toEqual(before); expect(raster.readBeautyRaster).not.toHaveBeenCalled();
  });
  it("refuses a duplicate retry while an existing detection is pending", async () => {
    const state = useFaceDetection(); let resolve!: (value: FaceDetectionJob) => void;
    vi.mocked(faceLandmarksApi.create).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const retry = state.retryBeautyDetection(); await vi.advanceTimersByTimeAsync(200);
    expect(await state.retryBeautyDetection()).toBe(false);
    resolve(fineJob(faces())); await vi.advanceTimersByTimeAsync(200);
    expect(await retry).toBe(true); expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
  });
});
