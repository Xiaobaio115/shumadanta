import { computed, onScopeDispose, ref, watch } from "vue";
import { defineStore } from "pinia";
import { api } from "../api/client";
import { faceLandmarksApi } from "../api/face-detection";
import type { FaceDetectionJob, Recipe } from "../api/types";
import { beautyParams, beautyPreset, type BeautyLevel, type BeautyPreset } from "../domain/beauty";
import { overlappingBeautyFaces, representativeCheek } from "../domain/beauty-sampling";
import { FACE_MODEL_SHA256, faceDetectionError, faceRetouchLayer } from "../domain/face-detection";
import { LANDMARK_MODEL_SHA256 } from "../domain/face-landmarks";
import { localLayersError } from "../domain/mask-validation";
import { clone, recipeHash } from "../domain/recipe";
import { findLocalDraft } from "../domain/draft-storage";
import { storage } from "../domain/storage";
import { readBeautyRaster } from "../services/beauty-raster";
import { useEditor, type EditorDocument } from "./editor";
import { useWorkspace } from "./workspace";

export interface BatchBeautyItem {
  photoId: string; name: string; status: "PENDING" | "DETECTING" | "APPLIED" | "REVIEW";
  message: string; basisId?: string; version?: number; sourceSha256?: string;
  width?: number; height?: number; jobId?: string; draftHash?: string;
  faces?: { instanceId: string; layerId: string }[]; consensus?: number;
}
export interface BatchBeautyRun {
  version: 1; id: string; projectId: string; createdAt: string; finishedAt?: string;
  preset: BeautyPreset; strength: number; modelSha256: string; detectorModelSha256: string;
  items: BatchBeautyItem[];
}
interface FrozenTarget {
  document: EditorDocument; draft: Recipe; generation: number; basisId: string; version: number;
  sourceSha256: string; width: number; height: number;
}
const pendingStates = new Set(["QUEUED", "RUNNING", "RETRY_WAIT", "CANCEL_REQUESTED"]);
const text = (e: unknown) => e instanceof Error ? e.message : "处理失败，请复核后重试。";
const key = (projectId: string) => "batch-beauty:" + projectId;
// Stored runs are receipts only. They never authorize an automatic write or replay.
function validReceipt(value: unknown, projectId: string): value is BatchBeautyRun {
  if (!value || typeof value !== "object") return false;
  const r = value as BatchBeautyRun;
  return r.version === 1 && r.projectId === projectId && typeof r.id === "string" &&
    typeof r.createdAt === "string" && Number.isInteger(r.strength) && r.strength >= 1 && r.strength <= 100 &&
    !!r.preset && ["NATURAL", "BALANCED", "POLISHED"].includes(r.preset.id) &&
    JSON.stringify(r.preset) === JSON.stringify(beautyPreset(r.preset.id)) &&
    r.modelSha256 === LANDMARK_MODEL_SHA256 && r.detectorModelSha256 === FACE_MODEL_SHA256 &&
    Array.isArray(r.items) && r.items.length >= 1 && r.items.length <= 20 &&
    new Set(r.items.map(i => i?.photoId)).size === r.items.length &&
    r.items.every(i => !!i && typeof i.photoId === "string" && i.photoId.length > 0 && i.photoId.length <= 200 &&
      typeof i.name === "string" && typeof i.message === "string" &&
      ["PENDING", "DETECTING", "APPLIED", "REVIEW"].includes(i.status));
}
export const useBatchBeauty = defineStore("batch-beauty", () => {
  const ws = useWorkspace(), editor = useEditor();
  const runs = ref<Record<string, BatchBeautyRun>>({}), running = ref(false), stopRequested = ref(false);
  const error = ref(""), storageError = ref(false);
  const current = computed(() => runs.value[ws.projectId]);
  const available = computed(() => ["FACE_LANDMARKS", "FACE_PROTECTION", "SHARED_FACE_PROTECTION"].every(id =>
    ws.capabilities?.tools.some(t => t.toolId === id && t.availability === "READY")));
  let disposed = false;
  const requests = new Set<AbortController>();
  function abortRequests() {
    for (const controller of requests) controller.abort(new Error("项目已切换或关闭，未继续修改该照片。"));
  }
  async function bounded<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController(); requests.add(controller);
    const timeout = setTimeout(() => controller.abort(new Error("本机服务响应超时，本项未应用；请检查服务后重试。")), 30000);
    let abort: () => void = () => {};
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(controller.signal.reason);
      controller.signal.addEventListener("abort", abort, { once: true });
    });
    try { return await Promise.race([action(controller.signal), interrupted]); }
    finally { clearTimeout(timeout); controller.signal.removeEventListener("abort", abort); requests.delete(controller); }
  }
  onScopeDispose(() => { disposed = true; stopRequested.value = true; abortRequests(); });
  watch(() => ws.projectId, (projectId, previous) => {
    if (previous && projectId !== previous) abortRequests();
    if (!projectId || runs.value[projectId]) return;
    const saved = storage.read<unknown>(key(projectId), null);
    if (!validReceipt(saved, projectId)) return;
    for (const item of saved.items) if (item.status === "PENDING" || item.status === "DETECTING") {
      item.status = "REVIEW"; item.message = "上次处理已中断；先检查草稿，再按当前版本重试。";
    }
    runs.value[projectId] = saved;
  }, { immediate: true });
  function persist(run: BatchBeautyRun) {
    storageError.value = !storage.write(key(run.projectId), run);
  }
  function review(item: BatchBeautyItem, message: string) { item.status = "REVIEW"; item.message = message; }
  function ensureProject(run: BatchBeautyRun) {
    if (disposed || ws.projectId !== run.projectId) throw new Error("项目已切换，未继续修改该照片。");
  }
  function clean(doc: EditorDocument | undefined) {
    if (!doc) throw new Error("照片未能加载，请检查导入状态。");
    if (findLocalDraft(doc.photo.id) !== null) throw new Error("本机已有待保存草稿（可能来自另一窗口），请先打开照片复核。" );
    if (doc.dirty || doc.recovery) throw new Error("已有未保存或待恢复的草稿，请先处理后重试。");
    if (doc.busy || doc.conflict || doc.storageError) throw new Error("照片正在处理、存在版本冲突或草稿存储异常，请先复核。");
    if (doc.draft.schemaVersion !== 2) throw new Error("该照片配方版本不支持批量人像精修。");
    if (doc.draft.localAdjustments.some(l => l.enabled && l.kind === "LOCAL_RETOUCH" && l.params.amount > 0))
      throw new Error("已有柔肤选区，请逐图复核，避免重复叠加。");
    return doc;
  }
  async function capture(run: BatchBeautyRun, item: BatchBeautyItem): Promise<FrozenTarget> {
    ensureProject(run);
    await bounded(async signal => { await editor.open(item.photoId, false, signal); signal.throwIfAborted(); });
    const doc = clean(editor.documents[item.photoId]);
    if (doc.photo.projectId !== run.projectId || doc.draft.source?.photoId !== item.photoId || doc.base.source?.photoId !== item.photoId)
      throw new Error("照片或配方不属于本次选集。");
    if (!doc.base.source || !doc.draft.source || doc.base.source.originalSha256 !== doc.draft.source.originalSha256) throw new Error("原图身份不一致，请重新加载照片。");
    const frozen = { document: doc, draft: doc.draft, generation: doc.generation, basisId: doc.basisId,
      version: doc.photo.version, sourceSha256: doc.base.source.originalSha256,
      width: doc.photo.width ?? 0, height: doc.photo.height ?? 0 };
    Object.assign(item, { basisId: frozen.basisId, version: frozen.version, sourceSha256: frozen.sourceSha256, width: frozen.width, height: frozen.height });
    await checkServer(run, item, frozen);
    return frozen;
  }
  function checkLocal(run: BatchBeautyRun, item: BatchBeautyItem, f: FrozenTarget) {
    ensureProject(run);
    const doc = clean(editor.documents[item.photoId]);
    if (doc !== f.document || doc.draft !== f.draft || doc.generation !== f.generation ||
        doc.basisId !== f.basisId || doc.photo.version !== f.version || doc.draft.source?.originalSha256 !== f.sourceSha256)
      throw new Error("排队期间照片或草稿已变化，本项待复核。");
  }
  async function checkServer(run: BatchBeautyRun, item: BatchBeautyItem, f: FrozenTarget) {
    const photo = await bounded(signal => api.photo(item.photoId, signal));
    checkLocal(run, item, f);
    if (photo.id !== item.photoId || photo.projectId !== run.projectId || photo.version !== f.version ||
        photo.currentRevisionId !== f.basisId || photo.currentRevision?.recipe.source?.originalSha256 !== f.sourceSha256 ||
        photo.width !== f.width || photo.height !== f.height)
      throw new Error("照片正式版本已变化；请重新加载照片后复核，未覆盖其他窗口的修改。");
  }
  async function processItem(run: BatchBeautyRun, item: BatchBeautyItem, f: FrozenTarget) {
    checkLocal(run, item, f);
    if (!available.value) throw new Error("本机人脸定位或五官保护服务不可用，请恢复后重试。");
    item.status = "DETECTING"; item.message = "正在按此照片定位人脸"; persist(run);
    let job: FaceDetectionJob = await bounded(signal => faceLandmarksApi.create(item.photoId, signal));
    const jobId = job.jobId, deadline = Date.now() + 120000;
    if (!jobId) throw new Error("定位任务缺少标识。");
    item.jobId = jobId; persist(run);
    for (;;) {
      checkLocal(run, item, f);
      if (job.photoId !== item.photoId || job.jobId !== jobId || !Number.isFinite(job.progress) || job.progress < 0 || job.progress > 1)
        throw new Error("定位任务与该照片不匹配，本项未应用。");
      if (!pendingStates.has(job.state)) break;
      if (Date.now() > deadline) throw new Error("等待定位超时；可稍后按当前版本重试。");
      await new Promise(resolve => setTimeout(resolve, 600));
      job = await bounded(signal => faceLandmarksApi.get(item.photoId, jobId, signal));
    }
    if (job.state !== "SUCCEEDED") throw new Error("定位未完成（" + (job.errorCode || job.state) + "），本项未应用。");
    const detection = job.detection;
    const issue = faceDetectionError(detection, f);
    if (issue) throw new Error(issue);
    if (!detection || detection.version !== "mediapipe-landmarks-v1") throw new Error("本次需要精细人脸定位结果。");
    if (!detection.faces.length) throw new Error("未取得可用人脸，请手动检查照片。");
    if (detection.truncated || detection.skippedFaces) throw new Error("存在未完成定位的人脸；为避免漏修或误修，本项待人工复核。");
    if (f.draft.localAdjustments.length + detection.faces.length > 8) throw new Error("该照片图层不足以容纳所有人脸（最多8层），未部分应用。");
    const raster = await readBeautyRaster(f.document.originalUrl, new AbortController().signal);
    checkLocal(run, item, f);
    let consensus = 0;
    const overlaps = overlappingBeautyFaces(detection.faces);
    const layers = detection.faces.map(face => {
      const layer = faceRetouchLayer(face), sample = representativeCheek(face, raster, f.width, f.height, overlaps.has(face.id));
      if (sample.method === "consensus") consensus++;
      layer.params = beautyParams(face, run.preset.id, sample.sample);
      Object.assign(layer.params, { amount: run.preset.amount * run.strength / 100, radius: run.preset.radius, detailProtection: run.preset.detailProtection });
      Object.assign(layer.params.skinRange!, { tolerance: run.preset.tolerance, softness: run.preset.softness });
      return layer;
    });
    const problem = localLayersError([...f.draft.localAdjustments, ...layers]);
    if (problem) throw new Error(problem);
    await checkServer(run, item, f);
    if (!editor.updateCleanDocument(item.photoId, f, draft => draft.localAdjustments.push(...layers)))
      throw new Error("草稿已变化或选区无效，本项未应用，请逐图复核。");
    // Receipt success means draft generation only; preview/save retain their own error states.
    item.faces = layers.map((layer, index) => ({ instanceId: item.photoId + ":" + f.sourceSha256 + ":" + detection.faces[index]!.id, layerId: layer.id }));
    item.consensus = consensus;
    item.draftHash = await recipeHash(f.document.draft);
    item.status = "APPLIED";
    item.message = "已生成 " + layers.length + " 个人脸选区的草稿；" + consensus + " 个完成多点取色，其余使用几何取样。请检查预览后保存。";
  }
  async function execute(run: BatchBeautyRun, items: BatchBeautyItem[]) {
    running.value = true; stopRequested.value = false; error.value = ""; delete run.finishedAt;
    const frozen = new Map<string, FrozenTarget>();
    try {
      // Freeze every baseline before the first inference, not as the queue advances.
      for (const item of items) {
        if (stopRequested.value) { review(item, "尚未处理，已停止；可单独重试。"); continue; }
        try { frozen.set(item.photoId, await capture(run, item)); }
        catch (e) { review(item, text(e)); }
        persist(run);
      }
      for (const item of items) {
        const f = frozen.get(item.photoId); if (!f) continue;
        if (stopRequested.value) review(item, "尚未处理，已停止；可单独重试。");
        else try { await processItem(run, item, f); } catch (e) { review(item, text(e)); }
        persist(run);
      }
    } finally { running.value = false; run.finishedAt = new Date().toISOString(); persist(run); }
  }
  async function start(ids: string[], level: BeautyLevel, strength: number) {
    if (running.value) return;
    if (ws.mode !== "studio" || !ws.projectId || !available.value) { error.value = "请在专业工作室连接人脸定位和五官保护服务。"; return; }
    const targets = [...new Set(ids)];
    if (!targets.length || targets.length > 20 || !["NATURAL", "BALANCED", "POLISHED"].includes(level) || !Number.isInteger(strength) || strength < 1 || strength > 100) {
      error.value = "请选择1–20张照片和1–100的强度。"; return;
    }
    const run: BatchBeautyRun = { version: 1, id: crypto.randomUUID(), projectId: ws.projectId, createdAt: new Date().toISOString(),
      preset: clone(beautyPreset(level)), strength, modelSha256: LANDMARK_MODEL_SHA256, detectorModelSha256: FACE_MODEL_SHA256,
      items: targets.map(photoId => ({ photoId, name: ws.photoCache[photoId]?.displayName ?? photoId, status: "PENDING", message: "等待定位" })) };
    runs.value[run.projectId] = run;
    const stored = runs.value[run.projectId]!; persist(stored); await execute(stored, stored.items);
  }
  async function retry(photoId: string) {
    const run = current.value, item = run?.items.find(i => i.photoId === photoId);
    if (running.value || ws.mode !== "studio" || !run || !item || item.status !== "REVIEW") return;
    if (!available.value || !validReceipt(run, ws.projectId)) { error.value = "服务或预设版本已变化，请重新检查能力并创建新批次。"; return; }
    item.status = "PENDING"; item.message = "按当前版本重新检查";
    await execute(run, [item]);
  }
  function stop() { stopRequested.value = true; }
  return { current, running, stopRequested, available, error, storageError, start, retry, stop };
});
