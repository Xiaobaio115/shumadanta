import { computed, onScopeDispose, ref, watch } from "vue";
import { defineStore } from "pinia";
import { api, ApiError } from "../api/client";
import { OBJECT_FINE_HINT_VERSION, OBJECT_HINT_VERSION, OBJECT_SELECTION_VERSION, objectSelectionApi } from "../api/object-selection";
import type { ObjectSelectionHint, ObjectSelection, ObjectSelectionJob } from "../api/types";
import { strictlyInside } from "../domain/polygon-geometry";
import { maskError } from "../domain/mask-validation";
import { useEditor, type EditorDocument } from "./editor";
import { useMasks } from "./masks";
import { useWorkspace } from "./workspace";

const ACTIVE_STATES = new Set(["QUEUED", "RUNNING", "RETRY_WAIT", "CANCEL_REQUESTED"]);
const POLL_MS = 650;
const TIMEOUT_MS = 90_000;

interface Context {
  projectId: string;
  photoId: string;
  sourceSha256: string;
  width: number;
  height: number;
  doc: EditorDocument;
  base: EditorDocument["base"];
  basisId: string;
  baselineEpoch: number;
  layerId: string;
  pointsKey: string;
  geometryKey: string;
  hintsKey: string;
  fineConnections: boolean;
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "物体贴合请求失败，请重试。";

function failureText(code: string | null | undefined) {
  switch (code) {
    case "INVALID_OBJECT_HINTS":
      return "提示位置无效或保留与排除范围重叠。请缩小标记或移除冲突提示，保留提示须落在粗圈内。原选区已保留。";
    case "OBJECT_HINTS_UNSATISFIED":
      return "本次结果无法同时满足保留和排除提示。原选区与提示已保留，请调整粗圈或标记后重试。";
    case "OBJECT_SELECTION_TOO_COMPLEX":
      return "孔洞或轮廓过于复杂，请缩小圈选范围或分次手动圈选。原选区已保留，不会自动把孔洞填上。";
    case "OBJECT_NOT_FOUND":
      return "画面中没有足够清晰的物体边缘。请把粗圈画得更贴近物体，或换一张边缘反差更明显的照片。";
    case "OBJECT_REFINE_UNAVAILABLE":
      return "本机物体贴合服务不可用，请启动本地处理服务后重试。不会上传照片。";
    case "JOB_TIMEOUT":
      return "物体贴合超过时限仍未完成。请缩小粗圈范围后重试。";
    case "INVALID_OBJECT_SELECTION":
    case "INVALID_OBJECT_REQUEST":
      return "圈选顶点无效或面积过小，请重新圈出要贴合的物体。";
    default:
      return "物体贴合失败" + (code ? "（" + code + "）" : "") + "，请重试或改用手动拖顶点微调。";
  }
}

export const useObjectSelection = defineStore("object-selection", () => {
  const editor = useEditor(), ws = useWorkspace(), masks = useMasks();
  const job = ref<ObjectSelectionJob | null>(null);
  const loading = ref(false), error = ref(""), message = ref("");
  const hints = ref<ObjectSelectionHint[]>([]);
  const hintTool = ref<ObjectSelectionHint["kind"] | null>(null);
  const hintRadius = ref(.008);
  const hintStroke = ref(false);
  const selectedHintIndex = ref(-1);
  const selectedHint = computed(() => hints.value[selectedHintIndex.value] ?? null);
  const fineConnections = ref(false);
  const fineHintsAvailable = computed(() =>
    ws.capabilities?.tools.some(tool => tool.toolId === "OBJECT_REFINE_FINE_HINTS" && tool.availability === "READY") ?? false);
  const hintsAvailable = computed(() =>
    ws.capabilities?.tools.some(tool => tool.toolId === "OBJECT_REFINE_HINTS" && tool.availability === "READY") ?? false);
  const canMark = computed(() => hintsAvailable.value && available.value && !busy.value && !!capture());
  const marking = computed(() => !!hintTool.value && canMark.value && masks.editing);
  let generation = 0, context: Context | null = null, transientFailures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  const deferredCancels = new Set<string>();

  const available = computed(() =>
    ws.capabilities?.tools.some(tool => tool.toolId === "OBJECT_REFINE" && tool.availability === "READY") ?? false,
  );
  const unavailableReason = computed(() =>
    ws.capabilities?.tools.find(tool => tool.toolId === "OBJECT_REFINE")?.reason ||
    "本机物体贴合不可用，请检查本地处理服务和 OpenCV 依赖。",
  );
  const professional = computed(() => ws.mode === "studio");
  const polygon = computed(() => masks.selected?.mask.kind === "POLYGON" ? masks.selected : null);
  const running = computed(() => !!job.value && ACTIVE_STATES.has(job.value.state));
  const busy = computed(() => loading.value || running.value);
  const unfinishedLasso = computed(() => masks.drawingLasso ||
    (!!masks.pendingLassoId && masks.pendingLassoId === masks.selectedId));
  const canApply = computed(() => available.value && !busy.value && !!capture() &&
    (!hints.value.length || hintsAvailable.value) && (!fineConnections.value || fineHintsAvailable.value));

  function resetHints() { hintStroke.value = false; selectedHintIndex.value = -1; hints.value = []; hintTool.value = null; fineConnections.value = false; }
  function setFineConnections(value: boolean) {
    if (busy.value || !professional.value || !hints.value.length || (value && !fineHintsAvailable.value)) return;
    fineConnections.value = value; error.value = "";
  }
  function setHintTool(kind: ObjectSelectionHint["kind"] | null) {
    if (kind === null) { hintTool.value = null; return; }
    if (!canMark.value || !["foreground", "background"].includes(kind)) return;
    selectedHintIndex.value = -1; hintTool.value = kind; masks.editing = true;
    error.value = "";
  }
  function setHintRadius(value: number) {
    if (Number.isFinite(value) && value >= .001 && value <= .05) hintRadius.value = value;
  }
  function setHintStroke(value: boolean) {
    if (canMark.value) { hintStroke.value = value; error.value = ""; }
  }
  function addHint(x: number, y: number) { return addHintStroke([{ x, y }]); }
  function addHintStroke(points: { x: number; y: number }[]) {
    if (!marking.value || !hintTool.value || !points.length) return false;
    if (points.length + hints.value.length > 32) {
      error.value = "最多添加32个提示，本笔未添加。请缩短笔划、增大标记半径或移除多余标记。"; return false;
    }
    if (!points.every(p => [p.x,p.y].every(v => Number.isFinite(v) && v >= 0 && v <= 1))) {
      error.value = "标记须在照片范围内，本笔未添加。"; return false;
    }
    const mask = polygon.value?.mask;
    if (hintTool.value === "foreground" && mask?.kind === "POLYGON" &&
        points.some(p => !strictlyInside([p.x,p.y], mask.points))) {
      error.value = "请在粗圈内部标记要保留的部分，本笔未添加。"; return false;
    }
    const kind = hintTool.value;
    hints.value = [...hints.value, ...points.map(p => ({ ...p, kind, radius: hintRadius.value }))];
    selectedHintIndex.value = hints.value.length - 1;
    error.value = ""; return true;
  }
  function selectHint(index: number) {
    if (!canMark.value || !Number.isInteger(index) || index < -1 || index >= hints.value.length) return false;
    selectedHintIndex.value = index; masks.editing = true;
    return true;
  }
  function updateHint(index: number, patch: Partial<Pick<ObjectSelectionHint, "x" | "y" | "radius">>) {
    if (!canMark.value || !Number.isInteger(index) || index < 0 || index >= hints.value.length) return false;
    const old = hints.value[index];
    const next = { ...old, x: patch.x ?? old.x, y: patch.y ?? old.y, radius: patch.radius ?? old.radius };
    if (![next.x, next.y].every(v => Number.isFinite(v) && v >= 0 && v <= 1) ||
        !Number.isFinite(next.radius) || next.radius < .001 || next.radius > .05) return false;
    if (next.kind === "foreground" && polygon.value?.mask.kind === "POLYGON" &&
        !strictlyInside([next.x,next.y], polygon.value.mask.points)) {
      error.value = "保留提示须位于粗圈内部，已保留原位置。"; return false;
    }
    hints.value = hints.value.map((hint, i) => i === index ? next : hint);
    selectedHintIndex.value = index; error.value = ""; return true;
  }
  function removeHint(index: number) {
    if (busy.value || !Number.isInteger(index) || index < 0 || index >= hints.value.length) return;
    hints.value = hints.value.filter((_, i) => i !== index);
    if (selectedHintIndex.value === index) selectedHintIndex.value = Math.min(index, hints.value.length - 1);
    else if (selectedHintIndex.value > index) selectedHintIndex.value--;
    if (!hints.value.length) fineConnections.value = false;
    error.value = "";
  }
  function clearHints() { if (!busy.value) { resetHints(); error.value = ""; } }

  function sourceKey(doc: EditorDocument) {
    return doc.draft.source?.originalSha256 || doc.base.source?.originalSha256 || "";
  }

  function capture(): Context | null {
    const doc = editor.active;
    // Only a committed polygon owns a refinement task; masks.layers may include a UI-only lasso.
    const layer = doc?.draft.localAdjustments.find(item => item.id === masks.selectedId);
    if (!doc || !editor.canEdit || unfinishedLasso.value || ws.mode !== "studio") return null;
    if (doc.photo.id !== ws.photoId || doc.photo.projectId !== ws.projectId) return null;
    if (doc.photo.importState !== "READY" || !layer || layer.mask.kind !== "POLYGON" || maskError(layer.mask)) return null;
    const sha = sourceKey(doc);
    if (!/^[a-f0-9]{64}$/.test(sha) || !sourceMatches(doc, ws.photoId, sha) ||
        !Number.isInteger(doc.photo.width) || (doc.photo.width ?? 0) <= 0 ||
        !Number.isInteger(doc.photo.height) || (doc.photo.height ?? 0) <= 0) return null;
    return {
      projectId: ws.projectId, photoId: ws.photoId, sourceSha256: sha,
      width: doc.photo.width ?? 0, height: doc.photo.height ?? 0,
      doc, base: doc.base, basisId: doc.basisId, baselineEpoch: editor.baselineEpoch,
      layerId: layer.id, pointsKey: JSON.stringify(layer.mask.points),
      geometryKey: JSON.stringify([layer.mask.version, layer.mask.points, layer.mask.holes]),
      hintsKey: JSON.stringify(hints.value), fineConnections: fineConnections.value,
    };
  }

  function sourceMatches(doc: EditorDocument, photoId: string, sha: string) {
    return [doc.draft.source, doc.base.source].every(source =>
      !source || (source.photoId === photoId && source.originalSha256 === sha));
  }

  function documentMatches(c: Context) {
    const doc = editor.active;
    return !!doc && doc === c.doc && ws.projectId === c.projectId && ws.photoId === c.photoId &&
      doc.photo.id === c.photoId && doc.photo.projectId === c.projectId && doc.photo.importState === "READY" &&
      doc.photo.width === c.width && doc.photo.height === c.height &&
      doc.base === c.base && doc.basisId === c.basisId && editor.baselineEpoch === c.baselineEpoch &&
      sourceKey(doc) === c.sourceSha256 && sourceMatches(doc, c.photoId, c.sourceSha256);
  }

  function layerOf(c: Context) {
    return editor.active?.draft.localAdjustments.find(layer => layer.id === c.layerId);
  }

  function layerUnchanged(c: Context) {
    const layer = layerOf(c);
    return !!layer && layer.mask.kind === "POLYGON" &&
      JSON.stringify([layer.mask.version, layer.mask.points, layer.mask.holes]) === c.geometryKey;
  }

  function current(token: number, c: Context | null): boolean {
    return token === generation && !!c && context === c && documentMatches(c) &&
      professional.value && available.value && editor.canEdit && !unfinishedLasso.value &&
      c.fineConnections === fineConnections.value && (!c.fineConnections || fineHintsAvailable.value) &&
      c.hintsKey === JSON.stringify(hints.value) && (c.hintsKey === "[]" || hintsAvailable.value) &&
      masks.selectedId === c.layerId && !!layerOf(c);
  }

  function stopRequests() {
    clearTimeout(timer); timer = undefined;
    clearTimeout(deadlineTimer); deadlineTimer = undefined;
    controller?.abort(); controller = undefined;
  }

  function releaseDeferredCancels(keepId?: string) {
    for (const id of deferredCancels) if (id !== keepId) void api.cancel(id).catch(() => {});
    deferredCancels.clear();
  }

  function cancelStaleCreation(value: ObjectSelectionJob, c: Context) {
    if (value?.photoId !== c.photoId || !value.jobId || !ACTIVE_STATES.has(value.state)) return;
    // The server deduplicates identical requests, so the new task may own this same job.
    if (job.value?.jobId === value.jobId && job.value.photoId === c.photoId) return;
    // Requests submit only outer points, so hole edits can still share a server job.
    // Use pointsKey for cancellation ownership; geometryKey still guards draft freshness.
    if (context && !job.value && context.projectId === c.projectId && context.photoId === c.photoId &&
        context.sourceSha256 === c.sourceSha256 && context.pointsKey === c.pointsKey && context.hintsKey === c.hintsKey && context.fineConnections === c.fineConnections) {
      deferredCancels.add(value.jobId);
      return;
    }
    void api.cancel(value.jobId).catch(() => {});
  }

  function reset() {
    generation++; stopRequests();
    releaseDeferredCancels();
    context = null; job.value = null; loading.value = false;
    error.value = ""; message.value = ""; transientFailures = 0;
  }

  function abandon(reason: string) {
    const id = running.value ? job.value?.jobId : undefined;
    reset();
    if (id) void api.cancel(id).catch(() => {});
    if (reason) message.value = reason;
  }

  function fail(reason: string) {
    abandon("");
    error.value = reason;
  }

  function schedule(token: number, c: Context, id: string) {
    clearTimeout(timer);
    timer = setTimeout(() => void poll(token, c, id), POLL_MS);
  }

  function armDeadline(token: number, c: Context) {
    clearTimeout(deadlineTimer);
    deadlineTimer = setTimeout(() => {
      if (token !== generation || !context) return;
      const id = job.value?.jobId;
      reset();
      error.value = "物体贴合超过 90 秒仍未完成，请缩小粗圈范围后重试。";
      if (id) void api.cancel(id).catch(() => {});
      else if (c.photoId) message.value = "";
    }, TIMEOUT_MS);
  }

  function validateSelection(selection: ObjectSelection | null, c: Context) {
    const prompted = c.hintsKey !== "[]";
    const hintVersion = c.fineConnections ? OBJECT_FINE_HINT_VERSION : OBJECT_HINT_VERSION;
    if (!selection || !(prompted ? selection.version === hintVersion : [OBJECT_SELECTION_VERSION, "grabcut-object-v1"].includes(selection.version)) ||
        (prompted && ((selection.version !== OBJECT_HINT_VERSION && selection.version !== OBJECT_FINE_HINT_VERSION) || !("inputHintCount" in selection) || selection.inputHintCount !== JSON.parse(c.hintsKey).length || selection.inputPointCount !== JSON.parse(c.pointsKey).length)) ||
        selection.sourceSha256 !== c.sourceSha256 ||
        selection.width !== c.width || selection.height !== c.height ||
        !Array.isArray(selection.points) || selection.points.length < 3 || selection.points.length > 256 ||
        selection.points.some(point => !Array.isArray(point) || point.length !== 2 ||
          point.some(value => !Number.isFinite(value) || value < 0 || value > 1)) ||
        !Number.isFinite(selection.areaRatio) || selection.areaRatio <= 0 || selection.areaRatio > 1) {
      return "贴合结果与当前照片不匹配或响应无效，请重试。";
    }
    // Validate v2 even when holes is empty; malformed responses must not be downgraded to v1.
    return maskError({ kind: "POLYGON", version: selection.version !== "grabcut-object-v1" ? 2 : 1,
      inverted: false, feather: 0, points: selection.points,
      ...(selection.version !== "grabcut-object-v1" ? { holes: selection.holes }
        : Object.hasOwn(selection, "holes") ? { holes: selection.holes } : {}) });
  }

  function accept(value: ObjectSelectionJob, token: number, c: Context, expectedId?: string) {
    if (!context || !current(token, c)) return;
    if (!value || value.photoId !== c.photoId || !value.jobId ||
        (expectedId && value.jobId !== expectedId) ||
        ![...ACTIVE_STATES, "SUCCEEDED", "FAILED", "CANCELLED"].includes(value.state) ||
        !Number.isFinite(value.progress) || value.progress < 0 || value.progress > 1) {
      fail("贴合任务与当前照片不匹配或响应无效，请重试。");
      return;
    }
    job.value = value;
    if (!ACTIVE_STATES.has(value.state)) {
      stopRequests();
      context = null;
      message.value = "";
    }
    if (value.state === "SUCCEEDED") {
      clearTimeout(deadlineTimer); deadlineTimer = undefined;
      const problem = validateSelection(value.selection, c);
      if (problem) { error.value = problem; loading.value = false; return; }
      if (!layerUnchanged(c)) {
        message.value = "贴合结果已返回，但选区在任务期间被修改，未覆盖你的调整。如需贴合请重新点击。";
        loading.value = false;
        return;
      }
      if (!masks.setPolygonById(c.layerId, value.selection!.points, value.selection!.version !== "grabcut-object-v1" ? value.selection!.holes : undefined)) {
        error.value = masks.message || "当前选区已不可编辑，贴合结果未写入草稿。";
        loading.value = false;
        return;
      }
      resetHints();
      const applied = layerOf(c)?.mask;
      const holeCount = applied?.kind === "POLYGON" && applied.version === 2 ? applied.holes.length : 0;
      message.value = (value.selection!.version === "grabcut-object-v1"
        ? "已加载旧版外轮廓结果；已有的 " + holeCount + " 个内部空洞已保留，旧结果不提供新增空洞。"
        : "已贴合一个连通物体的外轮廓，保留 " + holeCount + " 个内部空洞。") +
        "可继续拖顶点微调或整体移动；不包含其他分离物体，也不用于透明材质或发丝精细分割。";
      error.value = "";
      loading.value = false;
      return true;
    } else if (value.state === "FAILED") {
      clearTimeout(deadlineTimer); deadlineTimer = undefined;
      error.value = failureText(value.errorCode);
      loading.value = false;
    } else if (value.state === "CANCELLED") {
      clearTimeout(deadlineTimer); deadlineTimer = undefined;
      message.value = "物体贴合已取消，草稿未改变。";
      loading.value = false;
    } else {
      loading.value = true;
      message.value = "正在本机贴合物体边缘……" + Math.round(value.progress * 100) + "%";
      schedule(token, c, value.jobId);
    }
  }

  async function poll(token: number, c: Context, id: string) {
    if (!current(token, c)) return;
    controller = new AbortController();
    try {
      const value = await objectSelectionApi.get(c.photoId, id, controller.signal);
      if (!current(token, c)) return;
      transientFailures = 0;
      accept(value, token, c, id);
    } catch (e) {
      // Our own aborts invalidate the generation; an unsolicited AbortError still needs retry/cleanup.
      if (!current(token, c)) return;
      if (++transientFailures < 3) { schedule(token, c, id); return; }
      fail(errorText(e));
    }
  }

  async function start() {
    if (busy.value) return false;
    error.value = ""; message.value = "";
    if (!professional.value) { error.value = "物体贴边只用于专业工作室的套索选区。"; return false; }
    if (!available.value) { error.value = unavailableReason.value; return false; }
    const c = capture();
    if (!c) { error.value = "请先添加并选中一个套索选区，再贴合物体边缘。"; return false; }
    if (hints.value.length && !hintsAvailable.value) { error.value = "当前本机服务尚不支持保留/排除提示，请更新服务或清空提示后重试。"; return false; }
    if (fineConnections.value && (!hints.value.length || !fineHintsAvailable.value)) {
      error.value = "细连接服务尚未就绪，原选区与提示已保留。可关闭保留细连接后使用原有贴合。"; return false;
    }
    hintTool.value = null;
    reset();
    context = c; transientFailures = 0;
    const token = generation;
    loading.value = true;
    message.value = "正在本机贴合物体边缘……";
    armDeadline(token, c);
    try {
      const points = JSON.parse(c.pointsKey) as [number, number][];
      // Keep the create response observable: aborting it could hide a newly allocated server job ID.
      const value = c.hintsKey === "[]" ? await objectSelectionApi.create(c.photoId, points)
        : c.fineConnections
          ? await objectSelectionApi.createFineHinted(c.photoId, points, JSON.parse(c.hintsKey))
          : await objectSelectionApi.createHinted(c.photoId, points, JSON.parse(c.hintsKey));
      if (!current(token, c)) {
        cancelStaleCreation(value, c);
        return false;
      }
      const applied = accept(value, token, c) === true;
      releaseDeferredCancels(job.value?.jobId);
      return applied;
    } catch (e) {
      if (token !== generation) return false;
      fail(e instanceof ApiError ? failureText(e.code) : errorText(e));
      return false;
    }
  }

  async function cancel() {
    const id = running.value ? job.value?.jobId : undefined;
    reset();
    const token = generation;
    message.value = "已停止查看，正在请求取消贴合任务。";
    if (!id) { message.value = "已停止查看，草稿未改变。"; return; }
    try {
      await api.cancel(id);
      if (token !== generation) return;
      message.value = "已请求取消贴合任务，草稿未改变。";
    } catch (e) {
      if (token !== generation) return;
      message.value = "已停止查看，草稿未改变。";
      error.value = "取消请求未完成：" + errorText(e);
    }
  }

  watch(
    () => masks.selectedId,
    () => {
      resetHints();
      if (context) {
        if (masks.selectedId !== context.layerId) abandon("所选蒙版已变化，已停止贴合，草稿未改变。");
      } else reset();
    },
    { flush: "sync" },
  );
  watch(
    () => JSON.stringify(polygon.value?.mask),
    () => { if (context && !layerUnchanged(context)) abandon("选区在任务期间被修改，已停止贴合，未覆盖你的调整。"); },
    { flush: "sync" },
  );
  watch(
    [() => ws.projectId, () => ws.photoId, () => ws.mode, () => editor.active,
      () => editor.active?.base, () => editor.active?.basisId, () => editor.baselineEpoch,
      () => editor.active?.photo.id, () => editor.active?.photo.projectId, () => editor.active?.photo.importState,
      () => editor.active?.photo.width, () => editor.active?.photo.height,
      () => editor.active?.draft.source?.photoId, () => editor.active?.draft.source?.originalSha256,
      () => editor.active?.base.source?.photoId, () => editor.active?.base.source?.originalSha256],
    () => {
      resetHints();
      if (context) abandon("照片、模式或编辑基线已变化，已停止贴合。");
      // Completed feedback and pending cancel acknowledgements still belong to the old owner.
      else reset();
    },
    { flush: "sync" },
  );
  watch(
    () => polygon.value?.mask.kind === "POLYGON" ? JSON.stringify([polygon.value.mask.version, polygon.value.mask.points, polygon.value.mask.holes]) : "",
    () => resetHints(), { flush: "sync" },
  );
  watch(() => fineHintsAvailable.value, value => {
    if (!value && context?.fineConnections) abandon("细连接服务已离线，原选区与提示已保留。");
  }, { flush: "sync" });
  watch(() => fineConnections.value, value => {
    if (context && context.fineConnections !== value) abandon("贴合选项已改变，未覆盖草稿。");
  }, { flush: "sync" });
  watch(() => hintsAvailable.value, value => {
    if (!value) { hintTool.value = null; if (context && context.hintsKey !== "[]") abandon("提示服务已离线，原选区与提示已保留。"); }
  }, { flush: "sync" });
  watch(() => masks.editing, value => { if (!value) hintTool.value = null; }, { flush: "sync" });
  watch(
    () => editor.active?.draft.localAdjustments.map(layer => layer.id).join("|"),
    () => {
      if (context && !layerOf(context)) abandon("选区已删除，已停止贴合任务。");
    },
    { flush: "sync" },
  );

  watch(
    [() => editor.canEdit, () => available.value, () => unfinishedLasso.value],
    () => {
      if (context && (!editor.canEdit || !available.value || unfinishedLasso.value))
        abandon("当前选区正在重画或已不可贴合，已停止任务，未覆盖你的调整。");
    },
    { flush: "sync" },
  );

  // Undo/redo may change only color while retaining identical polygon coordinates.
  // Invalidate on an actual history move so a late result cannot erase the redo branch.
  const unsubscribeHistory = editor.$onAction(({ name, after }) => {
    if (!context || (name !== "undoDraft" && name !== "redoDraft")) return;
    const c = context, draft = c.doc.draft;
    after(() => {
      if (context === c && c.doc.draft !== draft)
        abandon("草稿已撤销或重做，已停止贴合，未覆盖你的调整。");
    });
  }, true);

  onScopeDispose(() => { unsubscribeHistory(); abandon(""); });

  return {
    job, loading, error, message, available, unavailableReason, professional,
    polygon, running, busy, canApply, start, cancel,
    hints, hintTool, hintRadius, hintStroke, setHintStroke, addHintStroke, hintsAvailable, canMark, marking,
    selectedHintIndex, selectedHint, selectHint, updateHint,
    fineConnections, fineHintsAvailable, setFineConnections,
    setHintTool, setHintRadius, addHint, removeHint, clearHints,
  };
});
