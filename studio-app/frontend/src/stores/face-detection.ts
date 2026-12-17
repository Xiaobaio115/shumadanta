import { computed, nextTick, onScopeDispose, ref, watch } from "vue";
import { defineStore } from "pinia";
import { api } from "../api/client";
import { faceDetectionApi, faceLandmarksApi } from "../api/face-detection";
import type { FaceDetection, FaceDetectionJob, LocalRetouch, Recipe } from "../api/types";
import { faceDetectionError, faceRetouchLayer, faceSelectionError } from "../domain/face-detection";
import { BEAUTY_PRESETS, beautyParams, beautyPreset, beautySummary, type BeautyLevel } from "../domain/beauty";
import { overlappingBeautyFaces, representativeCheek } from "../domain/beauty-sampling";
import { readBeautyRaster } from "../services/beauty-raster";
import { suppliesFaceProtection } from "../domain/face-protection";
import { localLayersError } from "../domain/mask-validation";
import { clone } from "../domain/recipe";
import { useEditor, type EditorDocument } from "./editor";
import { useWorkspace } from "./workspace";
import { useMasks } from "./masks";
import { useReshape } from "./reshape";
import { useOverlays } from "./overlays";
type FeedbackSource = "detection" | "beauty";
interface Context {
  feedbackSource?: FeedbackSource;
  projectId: string; photoId: string; basisId: string; sourceSha256: string;
  width: number; height: number; epoch: number; doc: EditorDocument; base: Recipe;
}
const activeStates = new Set(["QUEUED", "RUNNING", "RETRY_WAIT", "CANCEL_REQUESTED"]);
const incompleteBeautyError = "存在未完成定位的人脸，无法确认所有人物的五官保护；本次未修改照片。请重新检测，或到专业工作室检查人物后手动修图。";
const errorText = (e: unknown) => e instanceof Error ? e.message : "人脸检测请求失败，请重试。";
export const useFaceDetection = defineStore("face-detection", () => {
  const editor = useEditor(), ws = useWorkspace(), masks = useMasks(), reshape = useReshape(), overlays = useOverlays();
  const precision = ref<"BASIC" | "FINE">("BASIC");
  const selectedApi = () => precision.value === "FINE" ? faceLandmarksApi : faceDetectionApi;
  const capability = computed(() => precision.value === "FINE" ? "FACE_LANDMARKS" : "FACE_DETECT");
  const job = ref<FaceDetectionJob | null>(null), detection = ref<FaceDetection | null>(null);
  // Capture the pair at acceptance. Never infer the job from the latest result
  // when a target is edited, saved or restored later.
  let fineResult: { job: FaceDetectionJob; jobId: string; detection: FaceDetection; snapshot: string } | undefined;
  const selectedIds = ref<string[]>([]), reviewing = ref(false), previewReady = ref(false);
  const loading = ref(false), cancelling = ref(false), error = ref(""), message = ref("");
  const errorSource = ref<FeedbackSource>("detection");
  const beautyRetrying = ref(false), beautyRetryMessage = ref("");
  const capabilityBusy = ref(false);
  /** One-click beauty is a UI-level run; keep it out of `busy` so the panel can
   *  show its own progress without disabling detection controls mid-flow. */
  const finePreparing = ref(false);
  const beautifying = ref(false), beautyLayerIds = ref<string[]>([]);
  const beautySampling = ref(false), beautyConsensusIds = ref<string[]>([]);
  // Panel/request lifetimes are shorter than the draft's beauty pass. Track all
  // original IDs until the document/baseline changes, including IDs undone away.
  const beautyLayers = computed(() => {
    const ids = new Set(beautyLayerIds.value);
    return editor.active?.draft.localAdjustments.filter((layer): layer is LocalRetouch =>
      ids.has(layer.id) && layer.kind === "LOCAL_RETOUCH") ?? [];
  });
  // Read the surviving draft layers so manual edits and undo/redo remain truthful.
  const beautyState = computed(() => {
    const layers = beautyLayers.value;
    const preset = layers.length ? BEAUTY_PRESETS.find(p => layers.every(layer =>
      layer.enabled && layer.params.amount === p.amount &&
      layer.params.radius === p.radius && layer.params.detailProtection === p.detailProtection &&
      layer.params.skinRange?.enabled && layer.params.skinRange.tolerance === p.tolerance &&
      layer.params.skinRange.softness === p.softness)) : undefined;
    return { tracked: beautyLayerIds.value.length > 0, total: beautyLayerIds.value.length, count: layers.length, level: preset?.id ?? null };
  });
  const beautySamplingMessage = computed(() => {
    const layers = beautyLayers.value;
    if (!layers.length) return "";
    const consensus = layers.filter(layer => beautyConsensusIds.value.includes(layer.id)).length;
    return consensus === layers.length
      ? "当前 " + layers.length + " 个柔肤选区均已按同侧面颊的多点颜色选择取样位置。"
      : "当前 " + layers.length + " 个柔肤选区中，" + consensus + " 个已完成多点取色；其余 " + (layers.length - consensus) + " 个因取色信息不足使用几何取样位置，可在专业工作室重新取色。";
  });
  function feedbackSource(): FeedbackSource {
    return beautifying.value || beautyRetrying.value ? "beauty" : "detection";
  }
  function setError(text: string, source = feedbackSource()) {
    error.value = text; errorSource.value = text ? source : "detection";
  }
  let beautyController: AbortController | undefined;
  let generation = 0, attached = 0, context: Context | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined, controller: AbortController | undefined;
  let submission: Promise<FaceDetectionJob> | null = null;
  const available = computed(() => ws.capabilities?.tools.some(t => t.toolId === capability.value && t.availability === "READY") ?? false);
  const fineAvailable = computed(() => ws.capabilities?.tools.some(t => t.toolId === "FACE_LANDMARKS" && t.availability === "READY") ?? false);
  const sharedProtectionAvailable = computed(() => ws.capabilities?.tools.some(t => t.toolId === "SHARED_FACE_PROTECTION" && t.availability === "READY") ?? false);
  const protectionAvailable = computed(() => ws.capabilities?.tools.some(t => t.toolId === "FACE_PROTECTION" && t.availability === "READY") ?? false);
  const unavailableReason = computed(() => ws.capabilities?.tools.find(t => t.toolId === capability.value)?.reason || "本地人脸检测不可用，请检查检测模型、依赖和本机处理服务。");
  const running = computed(() => !!job.value && activeStates.has(job.value.state));
  const busy = computed(() => loading.value || cancelling.value || running.value);
  const faces = computed(() => detection.value?.faces ?? []);
  const protectedFaces = computed(() => editor.active?.draft.localAdjustments.filter(suppliesFaceProtection) ?? []);
  const unsharedFaces = computed(() => protectedFaces.value.filter(layer => !layer.params.sharedProtection?.enabled));
  function protectAllFaces() {
    if (!editor.canEdit || ws.mode !== "studio" || !sharedProtectionAvailable.value ||
        protectedFaces.value.length < 2 || !unsharedFaces.value.length) return false;
    return editor.update(recipe => {
      for (const layer of recipe.localAdjustments.filter(suppliesFaceProtection)) {
        if (!layer.params.sharedProtection?.enabled) layer.params.sharedProtection = { version: 1, enabled: true };
      }
    });
  }
  const selectionError = computed(() => faceSelectionError(detection.value, selectedIds.value, masks.layers.length));
  const canCreate = computed(() => protectionAvailable.value && !!detection.value && !busy.value && editor.canEdit && reviewing.value && previewReady.value && !selectionError.value);
  function capture(): Context | null {
    const doc = editor.active;
    if (!doc || !editor.canEdit || doc.photo.importState !== "READY" || doc.photo.id !== ws.photoId || doc.photo.projectId !== ws.projectId || doc.base.source?.photoId !== ws.photoId || !/^[a-f0-9]{64}$/.test(doc.base.source.originalSha256)) return null;
    return { projectId: ws.projectId, photoId: ws.photoId, basisId: doc.basisId, sourceSha256: doc.base.source.originalSha256, width: doc.photo.width ?? 0, height: doc.photo.height ?? 0, epoch: editor.baselineEpoch, doc, base: doc.base };
  }
  function matches(c: Context | null): c is Context {
    const now = capture();
    return !!c && !!now && now.doc === c.doc && now.base === c.base && now.projectId === c.projectId && now.photoId === c.photoId && now.basisId === c.basisId && now.epoch === c.epoch && now.sourceSha256 === c.sourceSha256 && now.width === c.width && now.height === c.height && editor.active?.draft.source?.photoId === c.photoId && editor.active.draft.source?.originalSha256 === c.sourceSha256;
  }
  const current = (token: number, c: Context | null) => token === generation && matches(c);
  function stopRequests() { clearTimeout(timer); timer = undefined; controller?.abort(); controller = undefined; }
  // Cancel detection/sampling requests without forgetting an already created pass.
  function reset() {
    generation++; stopRequests(); beautyController?.abort(); context = null; submission = null;
    fineResult = undefined;
    job.value = null; detection.value = null; selectedIds.value = []; reviewing.value = false; previewReady.value = false;
    loading.value = false; cancelling.value = false; setError(""); message.value = ""; beautyRetryMessage.value = "";
  }
  function clearBeautyPass() {
    beautyLayerIds.value = []; beautyConsensusIds.value = [];
  }
  function finishReview() { reviewing.value = false; previewReady.value = false; }
  function showCandidates() {
    if (!matches(context)) return;
    masks.editing = false; reshape.finish(); overlays.finish();
    context.doc.cropEditing = false; reviewing.value = true;
  }
  function schedule(token: number, c: Context, id: string) {
    clearTimeout(timer);
    timer = setTimeout(() => { void poll(token, c, id); }, 700);
  }
  function accept(value: FaceDetectionJob, token: number, c: Context, expectedId?: string) {
    if (!current(token, c)) return;
    if (!value || value.photoId !== c.photoId || !value.jobId || (expectedId && value.jobId !== expectedId) || ![...activeStates, "SUCCEEDED", "FAILED", "CANCELLED"].includes(value.state) || !Number.isFinite(value.progress) || value.progress < 0 || value.progress > 1) {
      setError("人脸检测任务与当前照片不匹配或响应无效，请重试。", c.feedbackSource); return;
    }
    fineResult = undefined;
    job.value = value;
    if (value.state === "SUCCEEDED") {
      const expectedVersion = precision.value === "FINE" ? "mediapipe-landmarks-v1" : "yunet-face-v1";
      const problem = value.detection?.version !== expectedVersion ? "定位结果与所选算法不匹配，请重新检测。" : faceDetectionError(value.detection, c);
      if (problem) { setError(problem, c.feedbackSource); finishReview(); return; }
      detection.value = clone(value.detection!);
      if (precision.value === "FINE" && typeof value.jobId === "string" && value.jobId.trim()) {
        fineResult = { job: job.value, jobId: value.jobId, detection: detection.value, snapshot: JSON.stringify(detection.value) };
      }
      message.value = faces.value.length ? "请选择人脸并确认选区。" : precision.value === "FINE" ? "没有可用的精细人脸轮廓，可改用快速定位或手动选区。" : "未检测到人脸，可改用手动柔肤选区。";
    } else if (value.state === "FAILED") {
      setError("人脸检测失败" + (value.errorCode ? "（" + value.errorCode + "）" : "") + "，可重试检测。", c.feedbackSource); finishReview();
    } else if (value.state === "CANCELLED") {
      message.value = "检测已取消。"; finishReview();
    } else schedule(token, c, value.jobId);
  }
  async function poll(token: number, c: Context, id: string) {
    if (!current(token, c)) return;
    controller = new AbortController();
    try { accept(await selectedApi().get(c.photoId, id, controller.signal), token, c, id); }
    catch (e) { if (current(token, c)) setError(errorText(e), c.feedbackSource); }
  }
  async function restoreLatest() {
    reset(); const c = capture(); if (!c) return;
    c.feedbackSource = feedbackSource(); context = c; const token = generation; loading.value = true; controller = new AbortController();
    try { const value = await selectedApi().latest(c.photoId, controller.signal); if (value) accept(value, token, c); }
    catch (e) { if (current(token, c)) setError(errorText(e), c.feedbackSource); }
    finally { if (current(token, c)) loading.value = false; }
  }
  async function start() {
    if (!available.value || busy.value || !capture()) return;
    const retryId = matches(context) && job.value && ["FAILED", "CANCELLED"].includes(job.value.state) ? job.value.jobId : null;
    reset(); const c = capture(); if (!c) return;
    c.feedbackSource = feedbackSource(); context = c; const token = generation; loading.value = true; showCandidates();
    // Do not abort a submitted mutation: cancellation must learn its returned job ID.
    const pending = retryId ? api.retry(retryId).then(j => ({ jobId: j.id, photoId: j.photoId, state: j.state, progress: j.progress, errorCode: j.errorCode ?? null, detection: null } as FaceDetectionJob)) : selectedApi().create(c.photoId);
    submission = pending;
    try {
      const value = await pending;
      if (retryId && current(token, c)) await poll(token, c, value.jobId);
      else accept(value, token, c);
    } catch (e) { if (current(token, c)) { setError(errorText(e), c.feedbackSource); finishReview(); } }
    finally { if (current(token, c)) { loading.value = false; submission = null; } }
  }
  /** Resolve once polling produced a result (or failed, timed out, or the
   *  document changed under us). Never leave a promise polling a dead context. */
  function waitForDetection(c: Context, token: number, timeout = 90000): Promise<FaceDetection | null> {
    return new Promise(resolve => {
      const started = Date.now();
      const tick = () => {
        if (!current(token, c)) return resolve(null);
        if (detection.value) return resolve(detection.value);
        if (error.value || job.value?.state === "CANCELLED" || job.value?.state === "FAILED") return resolve(null);
        if (Date.now() - started > timeout) { setError("人脸定位超时，请稍后重试或改用手动柔肤选区。"); return resolve(null); }
        setTimeout(tick, 250);
      };
      tick();
    });
  }

  /** Switching precision synchronously resets state and starts a "latest"
   *  lookup; wait for that lookup before deciding whether to submit a job. */
  function waitUntilIdle(c: Context, token: number, timeout = 20000): Promise<void> {
    return new Promise(resolve => {
      const started = Date.now();
      const tick = () => {
        if (!current(token, c) || !busy.value || Date.now() - started > timeout) return resolve();
        setTimeout(tick, 50);
      };
      tick();
    });
  }

  /** Pin a fine-detection request to its starting document and generation.
   * Cancellation, navigation and a replacement request invalidate the result. */
  async function prepareFineDetection(fresh = false) {
    const c = capture();
    if (!c || !fineAvailable.value || finePreparing.value) return null;
    finePreparing.value = true;
    try {
      if (precision.value !== "FINE") precision.value = "FINE";
      let token = generation;
      await waitUntilIdle(c, token);
      if (!current(token, c)) return null;
      if (loading.value || cancelling.value) { setError("人脸定位仍在准备，请稍后重试。"); return null; }
      if ((fresh || !detection.value) && !running.value) {
        const pending = start();
        token = generation;
        await pending;
      }
      if (!current(token, c)) return null;
      const result = detection.value ?? await waitForDetection(c, token);
      const pair = fineResult;
      if (!pair || result !== pair.detection) return null;
      const isCurrent = () => current(token, c) && precision.value === "FINE" && fineResult === pair &&
        job.value === pair.job && pair.job.state === "SUCCEEDED" && pair.job.photoId === c.photoId &&
        pair.job.jobId === pair.jobId && detection.value === result && JSON.stringify(result) === pair.snapshot;
      return isCurrent() ? Object.freeze({ jobId: pair.jobId, detection: result, isCurrent }) : null;
    } finally { finePreparing.value = false; }
  }

  /** One-click natural beauty: run real 478-point localization when needed,
   *  then add one tuned retouch layer per detected face with an automatic
   *  cheek skin sample. Clicking another level reuses those layers instead of
   *  stacking duplicates; each creation or level change is one undoable edit.
   *  Manual sliders stay available afterwards. */
  async function beautify(level: BeautyLevel) {
    if (beautifying.value || finePreparing.value) return { ok: false as const, layers: 0 };
    if (!editor.canEdit || !editor.active) return { ok: false as const, layers: 0 };
    if (!fineAvailable.value) {
      setError(ws.capabilities?.tools.find(t => t.toolId === "FACE_LANDMARKS")?.reason || "精细人脸定位不可用，请检查本机检测模型与处理服务。", "beauty");
      return { ok: false as const, layers: 0 };
    }
    if (!protectionAvailable.value) {
      setError("五官保护暂不可用，请更新并启动本地处理服务后重新检查能力。", "beauty");
      return { ok: false as const, layers: 0 };
    }
    if (!sharedProtectionAvailable.value) {
      setError("多人五官保护暂不可用，请更新本地处理服务后重新检查能力。", "beauty");
      return { ok: false as const, layers: 0 };
    }
    const origin = capture(), draft = editor.active.draft;
    beautifying.value = true;
    beautyRetryMessage.value = "";
    setError("");
    try {
      // Level switch on the pass we just created: update in place, one undo.
      const ids = new Set(beautyLayers.value.map(layer => layer.id));
      if (ids.size) {
        const preset = beautyPreset(level);
        if (!editor.update(recipe => {
          for (const layer of recipe.localAdjustments) {
            if (!ids.has(layer.id) || layer.kind !== "LOCAL_RETOUCH") continue;
            layer.params.amount = preset.amount;
            layer.params.radius = preset.radius;
            layer.params.detailProtection = preset.detailProtection;
            if (layer.params.skinRange) {
              layer.params.skinRange.tolerance = preset.tolerance;
              layer.params.skinRange.softness = preset.softness;
            }
          }
        })) return { ok: false as const, layers: 0 };
        message.value = "已将本次" + (ids.size < beautyLayerIds.value.length ? "剩余 " : " ") + ids.size + " 个柔肤选区切换为「" + preset.label + "」，参数已实时更新到草稿。";
        return { ok: true as const, layers: ids.size, updated: true as const };
      }

      const prepared = await prepareFineDetection();
      if (!prepared || !prepared.isCurrent() || !matches(origin)) return { ok: false as const, layers: 0 };
      if (editor.active?.draft !== draft) { setError("草稿已变化，请重新选择美颜档位。"); return { ok: false as const, layers: 0 }; }
      const result = prepared.detection;
      if (!result.faces.length) {
        message.value = result.skippedFaces
          ? "检测到 " + result.skippedFaces + " 张候选人脸，但未取得可靠五官轮廓，本次未修改照片。可换一张照片，或到专业工作室手动画选区。"
          : "没有检测到可用人脸，本次未修改照片。可换一张照片，或到专业工作室手动画选区。";
        return { ok: false as const, layers: 0 };
      }
      // A partial mesh result cannot protect the missing person's features.
      // Match batch beauty: refuse before sampling or touching draft/history;
      // explicit reviewed/manual selections remain available separately.
      if (result.truncated || result.skippedFaces) {
        setError(incompleteBeautyError);
        return { ok: false as const, layers: 0 };
      }
      const room = Math.max(0, 8 - masks.layers.length);
      // Every detected face must remain in the shared-protection layer set.
      if (room < result.faces.length) {
        setError("本次美颜需要 " + result.faces.length + " 个图层，当前剩余 " + room + " 个（最多8个）。"
          + (result.faces.length > 8 ? "人脸数超过图层上限，本次未修改照片。" : "请先释放足够图层后重试，本次未修改照片。"));
        return { ok: false as const, layers: 0 };
      }
      beautyController = new AbortController();
      beautySampling.value = true;
      const raster = await readBeautyRaster(editor.active!.originalUrl, beautyController.signal);
      beautySampling.value = false;
      if (!prepared.isCurrent() || !matches(origin)) return { ok: false as const, layers: 0 };
      if (editor.active?.draft !== draft) { setError("草稿已变化，请重新选择美颜档位。"); return { ok: false as const, layers: 0 }; }
      const consensusIds: string[] = [];
      let layers: LocalRetouch[];
      try {
        const overlaps = overlappingBeautyFaces(result.faces);
        layers = result.faces.map(face => {
          const layer = faceRetouchLayer(face);
          const sampled = representativeCheek(face, raster, result.width, result.height, overlaps.has(face.id));
          if (sampled.method === "consensus") consensusIds.push(layer.id);
          layer.params = beautyParams(face, level, sampled.sample);
          return layer;
        });
      } catch (e) { setError(errorText(e)); return { ok: false as const, layers: 0 }; }
      const problem = localLayersError([...masks.layers, ...layers]);
      if (problem) { setError(problem); return { ok: false as const, layers: 0 }; }
      if (!editor.update(recipe => { recipe.localAdjustments.push(...layers); })) return { ok: false as const, layers: 0 };
      finishReview(); selectedIds.value = []; setError("");
      beautyLayerIds.value = layers.map(layer => layer.id);
      beautyConsensusIds.value = consensusIds;
      masks.editing = false; masks.showOverlay = false; masks.selectedId = layers[0]!.id;
      message.value = beautySummary(level, layers.length);
      return { ok: true as const, layers: layers.length, updated: false as const };
    } finally {
      beautySampling.value = false; beautyController = undefined;
      beautifying.value = false;
    }
  }

  /** Fresh localization is a recovery step, never an implicit beauty edit. */
  async function retryBeautyDetection() {
    if (!capture() || !fineAvailable.value || busy.value || beautifying.value || finePreparing.value || beautyRetrying.value) return false;
    beautyRetrying.value = true; beautyRetryMessage.value = ""; setError("");
    try {
      const prepared = await prepareFineDetection(true);
      if (!prepared?.isCurrent()) return false;
      const result = prepared.detection;
      if (result.skippedFaces || result.truncated) { setError(incompleteBeautyError); return false; }
      if (!result.faces.length) { setError("没有检测到可用人脸，本次未修改照片。可换一张照片，或到专业工作室手动画选区。"); return false; }
      beautyRetryMessage.value = "人脸定位已更新，照片尚未修改。请选择美颜档位继续。";
      return true;
    } finally { beautyRetrying.value = false; }
  }

  function resumePolling() {
    if (context && matches(context) && job.value && running.value) { setError(""); void poll(generation, context, job.value.jobId); }
    else void restoreLatest();
  }
  async function cancel() {
    const pending = submission, id = running.value ? job.value?.jobId : null;
    reset(); const token = generation; cancelling.value = true;
    message.value = "已停止查看，正在请求取消检测。";
    try {
      const target = id ?? (pending ? (await pending).jobId : null);
      if (target) await api.cancel(target);
      if (token === generation) message.value = target ? "已请求取消检测，未修改草稿。" : "已关闭检测结果，未修改草稿。";
    } catch (e) { if (token === generation) setError("取消请求未完成：" + errorText(e)); }
    finally { if (token === generation) cancelling.value = false; }
  }
  async function refreshCapability() {
    if (capabilityBusy.value) return;
    capabilityBusy.value = true; const token = generation;
    try { const value = await api.capabilities(); if (token === generation) ws.capabilities = value; }
    catch (e) { if (token === generation) setError(errorText(e)); }
    finally { capabilityBusy.value = false; }
  }
  function toggle(id: string) {
    if (!matches(context) || !faces.value.some(face => face.id === id)) return;
    selectedIds.value = selectedIds.value.includes(id) ? selectedIds.value.filter(v => v !== id) : [...selectedIds.value, id];
    setError(""); message.value = ""; showCandidates();
  }
  function createSelections(): boolean {
    const c = context, result = detection.value;
    if (!matches(c) || !result) { setError("照片或编辑基线已变化，请重新检测。"); return false; }
    const problem = faceDetectionError(result, c) || faceSelectionError(result, selectedIds.value, masks.layers.length);
    if (problem) { setError(problem); return false; }
    if (busy.value || !reviewing.value || !previewReady.value) { setError("请先在完整原图中查看人脸候选。"); return false; }
    if (!protectionAvailable.value) { setError("五官保护暂不可用，请更新并启动本地处理服务后重新检查能力。"); return false; }
    let layers: LocalRetouch[];
    try { layers = result.faces.filter(face => selectedIds.value.includes(face.id)).map(faceRetouchLayer); }
    catch (e) { setError(errorText(e)); return false; }
    // Each receiver needs its own opt-in. With no neighbour the Worker leaves
    // pixels unchanged. Never infer consent for legacy or manually disabled layers.
    if (sharedProtectionAvailable.value) {
      for (const layer of layers) layer.params.sharedProtection = { version: 1, enabled: true };
    }
    const validation = localLayersError([...masks.layers, ...layers]);
    if (validation) { setError(validation); return false; }
    // Synchronous, atomic update: capacity and identity are checked again immediately before mutation.
    if (!matches(c) || !editor.update(recipe => { recipe.localAdjustments.push(...layers); })) return false;
    finishReview(); selectedIds.value = []; setError("");
    masks.select(layers[0]!.id); masks.locate();
    message.value = "已创建" + layers.length + "个五官保护柔肤选区，可拖动选区及保护点、缩放；撤销一次可撤回本次全部选区。";
    return true;
  }
  watch([() => ws.projectId, () => ws.photoId, () => editor.active, () => editor.active?.base, () => editor.active?.basisId, () => editor.active?.base.source?.originalSha256, () => editor.active?.draft.source?.originalSha256, () => editor.active?.draft.source?.photoId, () => editor.active?.photo.width, () => editor.active?.photo.height, () => editor.baselineEpoch], () => { reset(); clearBeautyPass(); }, { flush: "sync" });
  watch(() => editor.canEdit, reset, { flush: "sync" });
  watch([() => ws.projectId, () => ws.photoId, () => editor.active?.photo.id], () => {
    if (attached) void nextTick().then(() => { if (attached) void restoreLatest(); });
  });
  watch(() => [masks.editing, reshape.editing, overlays.editing, editor.active?.cropEditing], () => {
    if (masks.editing || reshape.editing || overlays.editing || editor.active?.cropEditing) finishReview();
  }, { flush: "sync" });
  watch(precision, () => { void restoreLatest(); }, { flush: "sync" });
  function attach() { if (++attached === 1) void restoreLatest(); }
  function detach() { attached = Math.max(0, attached - 1); if (!attached) reset(); }
  onScopeDispose(() => { attached = 0; reset(); clearBeautyPass(); });
  return { protectedFaces, unsharedFaces, protectAllFaces, precision, job, detection, faces, selectedIds, reviewing, previewReady, loading, cancelling, error, errorSource, message, beautyRetrying, beautyRetryMessage, available, fineAvailable, protectionAvailable, sharedProtectionAvailable, beautifying, beautySampling, beautySamplingMessage, beautyState, unavailableReason, running, busy, capabilityBusy, selectionError, canCreate, attach, detach, restoreLatest, start, cancel, resumePolling, refreshCapability, toggle, showCandidates, finishReview, createSelections, beautify, retryBeautyDetection, finePreparing, prepareFineDetection };
});
