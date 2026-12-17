import { isEyeshadowLayer, eyeshadowLayerLabel } from "../domain/eyeshadow-makeup";
import { alphaStroke, moveAlpha, affineAlpha } from "../domain/alpha-transform";
import { isBrowLayer, browLayerLabel } from "../domain/brow-makeup";
import { isHairLayer } from "../domain/hair-makeup";
import { isLipLayer, lipLayerLabel } from "../domain/lip-makeup";
import type { DrawableMaskKind, SubjectClass } from "../api/types";
import { createLocal } from "../domain/creative";
import { withPolygonContours, type PolygonRing } from "../domain/polygon-geometry";
import { computed, ref, watch } from "vue";
import { defineStore } from "pinia";
import { useEditor } from "./editor";
import { useWorkspace } from "./workspace";
import { clone, zeroColor, defaultRetouch } from "../domain/recipe";
import { localLayersError, recipeMasksError, keepBackground, maskPointCount, recipePointCount, strokeCapacityError } from "../domain/mask-validation";
import type { Background, CreativeLocal, BrushStroke, ColorParams, LocalAdjustment, RetouchParams, SelectionMask } from "../api/types";
export const maskName = (mask: SelectionMask) => mask.kind === "BRUSH" ? "画笔" : mask.kind === "POLYGON" ? "套索选区" : mask.kind === "ALPHA" ? "AI 主体" : mask.kind === "PROTECTED_RADIAL" ? "五官保护" : mask.kind === "RADIAL" ? "椭圆" : "线性渐变";
export const layerName = (layer: LocalAdjustment) => isEyeshadowLayer(layer) ? eyeshadowLayerLabel(layer.id) : isBrowLayer(layer) ? browLayerLabel(layer.id) : isHairLayer(layer) ? "自动发色" : isLipLayer(layer) ? lipLayerLabel(layer.id) : ({ LOCAL_RETOUCH: "柔肤", LOCAL_TINT: "妆发", LOCAL_BLUR: "模糊", LOCAL_HEAL: "仿制修补", LOCAL_COLOR: "", LOCAL_EXPOSURE: "" }[layer.kind]) + maskName(layer.mask);
export const layerExposure = (layer: Extract<LocalAdjustment, { kind: "LOCAL_COLOR" | "LOCAL_EXPOSURE" }>) => layer.kind === "LOCAL_COLOR" ? layer.params.exposureEv : layer.exposureEv;
export const layerSummary = (layer: LocalAdjustment) => !layer.enabled ? "已停用" : layer.kind !== "LOCAL_COLOR" && layer.kind !== "LOCAL_EXPOSURE" ? layerName(layer).replace(maskName(layer.mask), "") + " " + +(layer.params.amount * 100).toFixed(2) + "%" : (layerExposure(layer) > 0 ? "+" : "") + layerExposure(layer).toFixed(2) + " EV";
export const useMasks = defineStore("masks", () => {
  const editor = useEditor(), ws = useWorkspace();
  const selectedId = ref(""), editing = ref(false), sampling = ref(false), tool = ref<"transform" | "draw" | "add" | "erase" | "lasso">("transform"), showOverlay = ref(true), message = ref("");
  const brush = ref({ radius: .05, hardness: .5, opacity: 1 });
  const defaultLasso = { tolerance: .028, feather: .02 };
  const lasso = ref({ ...defaultLasso });
  const drawingSettings = computed(() => ws.mode === "creative" ? defaultLasso : lasso.value);
  // Keep an unfinished selection outside the persisted recipe and draft history.
  // It is visible to the controls, but only closing the contour commits it.
  const pendingLassoId = ref("");
  const pendingLasso = ref<LocalAdjustment | null>(null);
  const layers = computed(() => [...(editor.active?.draft.localAdjustments ?? []), ...(pendingLasso.value ? [pendingLasso.value] : [])]);
  const selected = computed(() => layers.value.find(l => l.id === selectedId.value));
  const pointCount = computed(() => selected.value ? maskPointCount(selected.value.mask) : 0);
  const totalPoints = computed(() => recipePointCount(layers.value));
  const alphaReady = ref(false);
  const canAffineAlpha = computed(() => ws.mode === "studio" && (ws.capabilities?.tools.some(t => t.toolId === "MASK_AFFINE" && t.availability === "READY") ?? false));
  const canTransformAlpha = computed(() => ws.mode === "studio" && (selected.value?.mask.kind !== "ALPHA" || selected.value.mask.version !== 4 || canAffineAlpha.value) && (ws.capabilities?.tools.some(t => t.toolId === "MASK_TRANSFORM" && t.availability === "READY") ?? false));
  const canRefineAlpha = computed(() => ws.mode === "studio" && (selected.value?.mask.kind !== "ALPHA" || selected.value.mask.version < 3 || canTransformAlpha.value) && (ws.capabilities?.tools.some(t => t.toolId === "MASK_REFINE" && t.availability === "READY") ?? false));
  const canFineRefineAlpha = computed(() => canRefineAlpha.value && selected.value?.mask.kind === "ALPHA" && (ws.capabilities?.tools.some(t => t.toolId === "MASK_FINE_REFINE" && t.availability === "READY") ?? false));
  const sourceShortEdge = computed(() => {
    const p = editor.active?.photo;
    return p && typeof p.width === "number" && typeof p.height === "number" && Number.isFinite(p.width) && Number.isFinite(p.height) && p.width > 0 && p.height > 0 ? Math.min(p.width, p.height) : 0;
  });
  const brushRadiusMin = computed(() => canFineRefineAlpha.value && sourceShortEdge.value > 0 ? Math.min(.5, Math.max(.00001, 1 / sourceShortEdge.value)) : .002);
  const brushRadiusPixels = computed(() => brush.value.radius * sourceShortEdge.value);
  function setBrushRadiusPixels(pixels: number) {
    if (!canFineRefineAlpha.value || !sourceShortEdge.value) { message.value = "当前本机服务不支持按像素精细修边。"; return; }
    const radius = pixels / sourceShortEdge.value;
    if (!Number.isFinite(radius) || radius < brushRadiusMin.value || radius > .5) { message.value = "画笔半径须至少1原图像素，且不超过原图短边的一半。"; return; }
    brush.value.radius = radius; message.value = "";
  }
  function stepBrushRadiusPixels(delta: number) {
    if (!canFineRefineAlpha.value || !Number.isFinite(delta) || !delta) return;
    const min = Math.max(1, Math.ceil(sourceShortEdge.value * .00001));
    const max = Math.floor(sourceShortEdge.value / 2);
    if (max < min) return;
    const px = Math.round(brushRadiusPixels.value * 1000) / 1000;
    const start = delta > 0 ? Math.floor(px) : Math.ceil(px);
    setBrushRadiusPixels(Math.max(min, Math.min(max, start + delta)));
  }
  // Only the next stroke's temporary setting changes; persisted repairs remain intact.
  watch(() => [brushRadiusMin.value, selected.value?.mask.kind, ws.photoId, ws.mode], () => {
    brush.value.radius = Math.max(brushRadiusMin.value, Math.min(.5, brush.value.radius));
  }, { flush: "sync" });
  const canStartStroke = computed(() => !!selected.value && (selected.value.mask.kind === "BRUSH" || (selected.value.mask.kind === "ALPHA" && canRefineAlpha.value && (selected.value.mask.version < 3 || canTransformAlpha.value) && alphaReady.value)) && Number.isFinite(brush.value.radius) && brush.value.radius >= brushRadiusMin.value && brush.value.radius <= .5 && !strokeCapacityError(selected.value.mask as import("../api/types").BrushMask | import("../api/types").AlphaMask, layers.value, 1));
  const polygonLayer = computed(() => selected.value?.mask.kind === "POLYGON" ? selected.value : undefined);
  const drawingLasso = computed(() => editing.value && tool.value === "lasso" && !!polygonLayer.value);
  watch(() => [ws.photoId, ws.mode, editor.active?.basisId, editor.canEdit], () => {
    dropPendingLasso(); editing.value = false; message.value = "";
    if (!selected.value) selectedId.value = layers.value[0]?.id ?? "";
  }, { flush: "sync" });
  // Recovery and draft undo may replace layers after canEdit has already changed.
  watch(() => layers.value.map(layer => layer.id), () => {
    if (!selected.value) selectedId.value = layers.value[0]?.id ?? "";
  }, { flush: "sync", immediate: true });
  watch(() => [selected.value?.id, editor.active?.cropEditing], () => {
    if (!selected.value || editor.active?.cropEditing) editing.value = false;
  }, { flush: "sync" });
  watch(() => [editing.value, selectedId.value, ws.photoId, ws.mode, editor.active?.basisId], () => { sampling.value = false; }, { flush: "sync" });
  function locate() {
    if (!selected.value || !editor.canEdit || !editor.active) return;
    editor.active.cropEditing = false;
    tool.value = selected.value.mask.kind === "BRUSH" ? "add" : "transform";
    showOverlay.value = true; editing.value = true;
  }
  function select(id: string) {
    if (!layers.value.some(l => l.id === id)) return;
    if (id !== pendingLassoId.value) dropPendingLasso();
    selectedId.value = id; locate(); message.value = "";
  }
  function add(kind: DrawableMaskKind) {
    if (!editor.canEdit) return;
    dropPendingLasso();
    if (layers.value.length >= 8) { message.value = "最多8个蒙版，请删除不需要的蒙版后再添加。"; return; }
    const id = "mask-" + crypto.randomUUID();
    const layer: LocalAdjustment = kind === "BRUSH" ? {
      id, kind: "LOCAL_COLOR", version: 1, enabled: true, params: zeroColor(),
      mask: { kind: "BRUSH", version: 1, inverted: false, strokes: [] },
    } : {
      id, kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: .5,
      mask: { kind, x1: .25, y1: kind === "RADIAL" ? .25 : .5, x2: .75, y2: kind === "RADIAL" ? .75 : .5, feather: .5, inverted: false },
    };
    editor.update(r => r.localAdjustments.push(layer));
    selectedId.value = id; locate();
    message.value = kind === "BRUSH" ? "在照片上绘制保留区域，再调整局部色彩。" : "拖动中心移动，拖动控制点调整范围。";
  }
  function addCreative(kind: CreativeLocal["kind"], maskKind: DrawableMaskKind) {
    if (!editor.canEdit) return;
    dropPendingLasso();
    const layer = createLocal(kind, maskKind), error = localLayersError([...layers.value, layer]);
    if (error) { message.value = error; return; }
    if (!editor.update(r => r.localAdjustments.push(layer))) return;
    selectedId.value = layer.id; locate();
    message.value = kind === "LOCAL_HEAL" ? "请设置取样偏移，再绘制目标区域；这是仿制取样修补，不是生成式AI。" : "在照片上手动选区，参数实时写入草稿。";
  }
  function addRetouch(kind: DrawableMaskKind) {
    if (!editor.canEdit) return;
    dropPendingLasso();
    const id = "retouch-" + crypto.randomUUID();
    const layer: LocalAdjustment = {
      id, kind: "LOCAL_RETOUCH", version: 1, enabled: true, params: defaultRetouch(),
      mask: kind === "BRUSH" ? { kind, version: 1, inverted: false, strokes: [] } :
        { kind, x1: .25, y1: kind === "RADIAL" ? .25 : .5, x2: .75, y2: kind === "RADIAL" ? .75 : .5, feather: .5, inverted: false },
    };
    const error = localLayersError([...layers.value, layer]);
    if (error) { message.value = error; return; }
    if (!editor.update(r => r.localAdjustments.push(layer))) return;
    selectedId.value = id; locate();
    message.value = "手动涂抹皮肤区域，避开眼睛、眉毛和嘴唇；不自动识别皮肤。";
  }

  /** Professional lasso: create a polygon layer and start drawing at once. */
  function addPolygon() {
    if (!editor.canEdit || !editor.active) return;
    dropPendingLasso();
    if (layers.value.length >= 8) { message.value = "最多8个蒙版，请删除不需要的蒙版后再添加。"; return; }
    const id = "lasso-" + crypto.randomUUID();
    // Zero exposure: an unfinished selection must not change pixels behind the
    // user's back. Presets or the exposure slider give it an effect.
    const layer: LocalAdjustment = {
      id, kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: 0,
      mask: { kind: "POLYGON", version: 1, inverted: false, feather: drawingSettings.value.feather,
        points: [[.3, .3], [.7, .3], [.7, .7], [.3, .7]] },
    };
    const error = localLayersError([...layers.value, layer]);
    if (error) { message.value = error; return; }
    pendingLassoId.value = id; pendingLasso.value = layer;
    selectedId.value = id;
    editing.value = true; showOverlay.value = true; sampling.value = false;
    editor.active.cropEditing = false;
    tool.value = "lasso";
    message.value = "沿物体边缘拖一圈会自动闭合；也可以逐点单击勾出多边形。";
  }
  /** M3: real semantic subject matte produced by the local CPU model at render time. */
  const SUBJECT_CLASS_ORDER: SubjectClass[] = ["HAIR", "BODY_SKIN", "FACE_SKIN", "CLOTHES", "ACCESSORY"];
  const normalizeSubjectClasses = (classes: SubjectClass[]) =>
    SUBJECT_CLASS_ORDER.filter(name => classes.includes(name));
  function setSubjectClasses(classes: SubjectClass[]) {
    // Only a real ALPHA layer owns semantic classes; touching anything else
    // would mark the draft dirty for no visible change.
    if (selected.value?.mask.kind !== "ALPHA" || isHairLayer(selected.value)) return;
    const next = normalizeSubjectClasses(classes);
    const current = selected.value.mask.classes ?? [];
    if (next.length === current.length && next.every((name, i) => name === current[i])) return;
    change(l => { if (l.mask.kind === "ALPHA") l.mask.classes = next; });
  }
  function addSubject(classes: SubjectClass[] = []) {
    if (!editor.canEdit) return "";
    dropPendingLasso();
    if (layers.value.length >= 8) { message.value = "最多8个蒙版，请删除不需要的蒙版后再添加。"; return ""; }
    const id = "subject-" + crypto.randomUUID();
    const layer: LocalAdjustment = {
      id, kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: 0,
      mask: { kind: "ALPHA", version: 1, inverted: false, feather: 0, classes: normalizeSubjectClasses(classes) },
    };
    const error = localLayersError([...layers.value, layer]);
    if (error) { message.value = error; return ""; }
    if (!editor.update(r => r.localAdjustments.push(layer))) return "";
    selectedId.value = id; editing.value = false; sampling.value = false;
    message.value = "人像识别已加入草稿，正在由本机模型计算预览；请在结果完成后确认主体与发丝边缘，识别失败时会明确提示。";
    return id;
  }
  function dropPendingLasso() {
    const id = pendingLassoId.value;
    pendingLassoId.value = "";
    if (!id) return false;
    pendingLasso.value = null;
    if (selectedId.value === id) selectedId.value = layers.value[0]?.id ?? "";
    return true;
  }
  function cancelLasso() {
    const dropped = dropPendingLasso();
    tool.value = "transform";
    message.value = dropped ? "已取消本次圈选，未写入草稿。" : "";
  }
  function finishEditing() {
    if (dropPendingLasso()) {
      tool.value = "transform"; editing.value = false;
      message.value = "已取消未完成的选区，草稿未改变。";
      return;
    }
    editing.value = false;
  }
  /** Replace a specific POLYGON layer by id. Job results must never be written
   *  into whichever layer happens to be selected when polling finishes. */
  function setPolygonById(id: string, points: PolygonRing, holes?: PolygonRing[]): boolean {
    const layer = layers.value.find(item => item.id === id);
    if (!layer || layer.mask.kind !== "POLYGON" || !editor.canEdit) return false;
    if (layer.mask.version === 2 && layer.mask.holes.length && holes?.length === 0) {
      message.value = "新的轮廓缺少原有空洞，已保留原选区。请重新圈选或新建选区，空洞不会自动填上。";
      return false;
    }
    const next: LocalAdjustment = { ...layer, mask: withPolygonContours(layer.mask, points, holes) };
    const committed = editor.active?.draft.localAdjustments ?? [];
    const proposed = id === pendingLassoId.value ? [...committed, next] : committed.map(item => item.id === next.id ? next : item);
    const error = localLayersError(proposed);
    if (error) { message.value = error; return false; }
    if (!editor.update(r => { r.localAdjustments = proposed; })) return false;
    if (id === pendingLassoId.value) { pendingLassoId.value = ""; pendingLasso.value = null; }
    if (selectedId.value === id) {
      tool.value = "transform";
    }
    message.value = "选区已应用：可拖顶点微调、拖中心整体移动，或调整蒙版曝光查看效果。";
    return true;
  }
  function setPolygon(points: PolygonRing, holes?: PolygonRing[]) {
    if (selected.value?.mask.kind !== "POLYGON") return;
    return setPolygonById(selected.value.id, points, holes);
  }
  function fillPolygonHole(target: { photoId: string; layerId: string; index: number; mask: import("../api/types").PolygonMask }): boolean {
    const layer = selected.value;
    if (!editor.canEdit || ws.mode !== "studio" || !editing.value || drawingLasso.value ||
        editor.active?.photo.id !== target.photoId || layer?.id !== target.layerId ||
        layer.mask.kind !== "POLYGON" || layer.mask.version !== 2 ||
        JSON.stringify(layer.mask) !== JSON.stringify(target.mask) ||
        !Number.isInteger(target.index) || target.index < 0 || target.index >= layer.mask.holes.length) return false;
    const next = clone(layer);
    if (next.mask.kind !== "POLYGON" || next.mask.version !== 2) return false;
    next.mask.holes.splice(target.index, 1);
    const proposed = editor.active.draft.localAdjustments.map(item => item.id === next.id ? next : item);
    const error = localLayersError(proposed);
    if (error) { message.value = error; return false; }
    if (!editor.update(r => { r.localAdjustments = proposed; })) return false;
    message.value = layer.mask.inverted
      ? `已移除内轮廓 ${target.index + 1}；反选下该区域不再受蒙版影响，可撤销恢复。`
      : `已填补内轮廓 ${target.index + 1}；其他孔洞保持不变，可撤销恢复。`;
    return true;
  }
  function editPolygon() {
    if (!polygonLayer.value || !editor.canEdit) return;
    locate();
    tool.value = "lasso";
    message.value = "沿物体边缘重新拖一圈可替换外轮廓，已有空洞会保留；轮廓无效时不会覆盖草稿，Esc 取消。";
  }
  function setLassoFeather(value: number) {
    lasso.value.feather = value;
    change(l => { if (l.mask.kind === "POLYGON") l.mask.feather = value; });
  }
  // PolygonMask uses ceil(feather * original short edge) per blur pass.
  const lassoRadius = computed(() => {
    const mask = selected.value?.mask;
    return mask?.kind === "POLYGON" && sourceShortEdge.value ? Math.ceil(mask.feather * sourceShortEdge.value) : null;
  });
  function setLassoRadius(pixels: number) {
    const edge = sourceShortEdge.value;
    if (ws.mode !== "studio" || !editor.canEdit || lassoRadius.value === null || lassoRadius.value === pixels ||
        ![0, 1, 2].includes(pixels) || pixels > edge * .05) return;
    const ratio = pixels / edge;
    
    // A detail correction belongs to this layer only, not the next lasso gesture.
    change(layer => { if (layer.mask.kind === "POLYGON") layer.mask.feather = ratio; });
  }
  function invertPolygon() {
    change(l => { if (l.mask.kind === "POLYGON") l.mask.inverted = !l.mask.inverted; });
  }
  function retouch(key: Exclude<keyof RetouchParams, "skinRange" | "sharedProtection">, value: number) {
    if (selected.value?.kind !== "LOCAL_RETOUCH") return;
    change(l => { if (l.kind === "LOCAL_RETOUCH") l.params[key] = value; });
  }
  function change(mutator: (layer: LocalAdjustment) => void) {
    if (!selected.value || !editor.canEdit) return;
    const next = clone(selected.value); mutator(next);
    const proposed = layers.value.map(l => l.id === next.id ? next : l);
    const error = localLayersError(proposed);
    if (error) { message.value = error; return; }
    if (next.id === pendingLassoId.value) pendingLasso.value = next;
    else editor.update(r => { r.localAdjustments = proposed.filter(layer => layer.id !== pendingLassoId.value); });
    message.value = "";
  }
  function setRange(mask: SelectionMask) {
    if (mask.kind === "ALPHA" && !canTransformAlpha.value) return;
    change(l => { l.mask = clone(mask); });
  }
  function moveAlphaTo(axis: "offsetX" | "offsetY", value: number) {
    const mask = selected.value?.mask;
    if (mask?.kind !== "ALPHA" || !canTransformAlpha.value) return;
    if (!Number.isFinite(value) || Math.abs(value) > 1) { message.value = "蒙版位移须为 −100% 至 100%。"; return; }
    const delta = value - (mask[axis] ?? 0);
    setRange(moveAlpha(mask, { x: 0, y: 0 }, { x: axis === "offsetX" ? delta : 0, y: axis === "offsetY" ? delta : 0 }));
  }
  function resetAlphaPosition() {
    if (selected.value?.mask.kind !== "ALPHA" || !canTransformAlpha.value) return;
    change(l => { if (l.mask.kind === "ALPHA" && l.mask.version >= 3) { l.mask.offsetX = 0; l.mask.offsetY = 0; } });
  }
  function setAlphaAffine(field: "scale" | "rotation", value: number) {
    const mask = selected.value?.mask;
    if (mask?.kind !== "ALPHA" || !canAffineAlpha.value || !editor.canEdit) return;
    const next = affineAlpha(mask, field === "scale" ? value : mask.scale ?? 1, field === "rotation" ? value : mask.rotation ?? 0);
    if (next === mask) return;
    change(l => { l.mask = next; });
  }
  function resetAlphaAffine() {
    if (selected.value?.mask.kind !== "ALPHA" || !canAffineAlpha.value) return;
    change(l => { if (l.mask.kind === "ALPHA" && l.mask.version === 4) { l.mask.scale = 1; l.mask.rotation = 0; l.mask.offsetX = 0; l.mask.offsetY = 0; } });
  }
  function color(key: keyof ColorParams, value: number) {
    change(l => { if (l.kind === "LOCAL_COLOR") l.params[key] = value; else if (l.kind === "LOCAL_EXPOSURE" && key === "exposureEv") l.exposureEv = value; });
  }
  function upgradeColor() {
    if (!selected.value || selected.value.id === pendingLassoId.value || selected.value.kind !== "LOCAL_EXPOSURE" || !editor.canEdit) return;
    const old = selected.value;
    const next: LocalAdjustment = { id: old.id, kind: "LOCAL_COLOR", version: 1, enabled: old.enabled, mask: clone(old.mask), params: { ...zeroColor(), exposureEv: old.exposureEv } };
    editor.update(r => { r.localAdjustments = r.localAdjustments.map(l => l.id === old.id ? next : l); });
    message.value = "已启用局部色彩，保留原来的曝光与选区。";
  }
  function remove() {
    if (!selected.value || !editor.canEdit) return;
    const id = selectedId.value;
    if (id === pendingLassoId.value) { cancelLasso(); editing.value = false; return; }
    editor.update(r => {
      r.localAdjustments = r.localAdjustments.filter(l => l.id !== id);
      if (r.background.foregroundMaskId === id) r.background = keepBackground();
    });
    selectedId.value = layers.value[0]?.id ?? ""; editing.value = false;
    if (selected.value) locate(); message.value = "已删除蒙版。";
  }
  function removeById(id: string) {
    if (id === pendingLassoId.value) { cancelLasso(); editing.value = false; return; }
    if (!editor.canEdit || !layers.value.some(layer => layer.id === id)) return;
    editor.update(r => {
      r.localAdjustments = r.localAdjustments.filter(layer => layer.id !== id);
      if (r.background.foregroundMaskId === id) r.background = keepBackground();
    });
    if (pendingLassoId.value === id) pendingLassoId.value = "";
    if (selectedId.value === id) { selectedId.value = layers.value[0]?.id ?? ""; editing.value = false; }
  }
  function duplicate() {
    if (!selected.value || selected.value.id === pendingLassoId.value || !editor.canEdit) return;
    const next = clone(selected.value); next.id = "mask-" + crypto.randomUUID();
    const proposed = [...(editor.active?.draft.localAdjustments ?? [])]; proposed.splice(layers.value.indexOf(selected.value) + 1, 0, next);
    const error = localLayersError(proposed); if (error) { message.value = error; return; }
    editor.update(r => { r.localAdjustments = proposed; }); selectedId.value = next.id; locate(); message.value = "已复制蒙版。";
  }
  function reorder(delta: number) {
    if (!selected.value || selected.value.id === pendingLassoId.value || !editor.canEdit) return;
    const index = layers.value.findIndex(l => l.id === selectedId.value), target = index + delta;
    if (target < 0 || target >= layers.value.length) return;
    editor.update(r => { const [layer] = r.localAdjustments.splice(index, 1); r.localAdjustments.splice(target, 0, layer!); });
  }
  function undoStroke() {
    if (selected.value?.mask.kind === "ALPHA" && !canRefineAlpha.value) return;
    change(l => { if (l.mask.kind === "BRUSH" || l.mask.kind === "ALPHA") l.mask.strokes?.pop(); });
  }
  function resetAlpha() {
    if (selected.value?.mask.kind !== "ALPHA" || !canRefineAlpha.value || (selected.value.mask.version >= 3 && !canTransformAlpha.value)) return;
    change(l => { if (l.mask.kind === "ALPHA") { if (l.mask.version >= 3) l.mask.strokes = []; else { l.mask.version = 1; delete l.mask.strokes; } } });
    message.value = "已恢复模型范围，保留位置、类别、羽化和图层参数。";
  }
  function refineAlpha(mode: "add" | "erase") {
    if (selected.value?.mask.kind !== "ALPHA" || !canRefineAlpha.value || (selected.value.mask.version >= 3 && !canTransformAlpha.value)) return;
    locate(); tool.value = mode;
  }
  function appendStroke(stroke: BrushStroke, aspect = 1) {
    if (!selected.value || (selected.value.mask.kind !== "BRUSH" && (selected.value.mask.kind !== "ALPHA" || !canRefineAlpha.value || (selected.value.mask.version >= 3 && !canTransformAlpha.value) || !alphaReady.value))) return;
    if (selected.value.mask.kind === "ALPHA") {
      const stored = alphaStroke(selected.value.mask, clone(stroke), -1, aspect);
      const legacyMin = selected.value.mask.version === 4 ? .0005 : .002;
      if (stored.radius < legacyMin && !canFineRefineAlpha.value) { message.value = "当前本机服务不支持精细修边，请更新服务后重试。"; return; }
    }
    const error = strokeCapacityError(selected.value.mask, layers.value, stroke.points.length);
    if (error) { message.value = error; return; }
    change(l => {
      if (l.mask.kind === "BRUSH") l.mask.strokes.push(clone(stroke));
      else if (l.mask.kind === "ALPHA") { if (l.mask.version < 3) l.mask.version = 2; (l.mask.strokes ??= []).push(alphaStroke(l.mask, clone(stroke), -1, aspect)); }
    });
  }
  function background(value: Background) {
    if (!editor.canEdit || !editor.active) return;
    const error = recipeMasksError({ ...editor.active.draft, background: value });
    if (error) { message.value = error; return; }
    editor.update(r => { r.background = clone(value); }); message.value = "";
  }
  function editRange() { if (editing.value) editing.value = false; else locate(); }
  return { canFineRefineAlpha, sourceShortEdge, brushRadiusMin, brushRadiusPixels, setBrushRadiusPixels, stepBrushRadiusPixels, canAffineAlpha, setAlphaAffine, resetAlphaAffine, canTransformAlpha, moveAlphaTo, resetAlphaPosition, alphaReady, canRefineAlpha, resetAlpha, refineAlpha, layers, selected, selectedId, editing, sampling, tool, brush, lasso, drawingSettings, showOverlay, locate, message, select, add, addCreative, addRetouch, addPolygon, addSubject, setSubjectClasses, setPolygon, setPolygonById, fillPolygonHole, editPolygon, setLassoFeather, lassoRadius, setLassoRadius, invertPolygon, polygonLayer, drawingLasso, retouch, change, setRange, remove, removeById, editRange, duplicate, reorder, undoStroke, appendStroke, color, upgradeColor, background, pointCount, totalPoints, canStartStroke, pendingLassoId, cancelLasso, finishEditing };
});
