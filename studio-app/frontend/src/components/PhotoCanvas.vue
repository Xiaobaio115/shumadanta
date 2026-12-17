<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { useEditor } from "../stores/editor";
import { useWorkspace } from "../stores/workspace";
import { useCanvasView, canvasBackdrops, inspectionViews } from "../stores/canvas-view";
import { geometryChanged, normalizeCrop, clone } from "../domain/recipe";
import { useMasks, layerName } from "../stores/masks";
import { useEasyRepair } from "../stores/easy-repair";
import { isRepairLayer, repairCenter, repairSource, clampRepairSource, withRepairRange } from "../domain/easy-repair";
import { maskViewport, shapeBounds } from "../domain/mask-focus";
import { probeBox, type ProbeBox, type ProbePoint } from "../domain/alpha-inspection";
import { moveAlpha } from "../domain/alpha-transform";
import { transformedMask, type MaskHandle } from "../domain/masks";
import { useOverlays } from "../stores/overlays";
import { compositionReady, inputFocused, type OverlayHandle } from "../domain/overlay-transform";
import OverlayTransform from "./OverlayTransform.vue";
import FaceCandidateOverlay from "./FaceCandidateOverlay.vue";
import { useFaceDetection } from "../stores/face-detection";
import MaskOverlay from "./MaskOverlay.vue";
import ObjectHintOverlay from "./ObjectHintOverlay.vue";
import { useObjectSelection } from "../stores/object-selection";
import PolygonSelectionOverlay from "./PolygonSelectionOverlay.vue";
import PolygonHoleTools from "./PolygonHoleTools.vue";
import ReshapeOverlay from "./ReshapeOverlay.vue";
import ParametricOverlay from "./ParametricOverlay.vue";
import { useParametricGeometry } from "../stores/parametric-geometry";
import { useReshape } from "../stores/reshape";
import { sourceDimensions, dragVector } from "../domain/reshape";
import BrushOverlay from "./BrushOverlay.vue";
import AlphaMaskOverlay from "./AlphaMaskOverlay.vue";
import { brushCoverageAt } from "../domain/brush-coverage";
import { imagePoint, moveBrush, visibleStrokeMode } from "../domain/brush";
import { appendBrushSample } from "../domain/brush-path";
import { strokeCapacityError } from "../domain/mask-validation";
import type { Crop, SelectionMask, BrushStroke, ManualControlPoint, PreviewQuality } from "../api/types";
import Icon from "./Icon.vue";
import { plainNavigation, rangeKey } from "../domain/keyboard-navigation";
import { useDisplayDensity } from "../composables/useDisplayDensity";
const props = defineProps<{ focus: boolean }>();
const emit = defineEmits<{
  "update:focus": [value: boolean];
  import: [];
  tasks: [];
}>();
const editor = useEditor(),
  ws = useWorkspace(),
  canvasView = useCanvasView(),
  masks = useMasks(),
  objectSelection = useObjectSelection(),
  repair = useEasyRepair(),
  reshape = useReshape(),
  shape = useParametricGeometry(),
  overlays = useOverlays(),
  faces = useFaceDetection(),
  resultImage = ref<HTMLElement>(),
  stage = ref<HTMLElement>(),
  originalImage = ref<HTMLElement>(),
  resultElement = ref<HTMLImageElement>(),
  originalElement = ref<HTMLImageElement>();
const polygonOverlay = ref<InstanceType<typeof PolygonSelectionOverlay>>();
const showPolygonHandles = ref(true);
const selectedPolygonHole = ref<number | null>(null);
const size = ref({ width: 800, height: 500 }),
  resultSize = ref({ width: 1, height: 1 }),
  originalSize = ref({ width: 1, height: 1 });
const density = useDisplayDensity();
// null follows the available canvas; explicit values are display pixels per preview pixel.
const fixedScale = ref<number | null>(null),
  pan = ref({ x: 0, y: 0 }),
  comparison = ref<"result" | "original" | "split" | "side">("result"),
  split = ref(50),
  space = ref(false),
  holdOriginal = ref(false);
const loadedResultUrl = ref(""), loadedQuality = ref<PreviewQuality | null>(null);
const resultBroken = ref(false),
  originalBroken = ref(false),
  cropDraft = ref<Crop | null>(null);
let resize: ResizeObserver | undefined;
const doc = computed(() => editor.active);
const faceMode = computed(() => faces.reviewing && editor.canEdit);
const loadedOriginalUrl = ref("");
const maskDraft = ref<SelectionMask | null>(null);
const repairDraft = ref<{ x: number; y: number } | null>(null);
const skinDraft = ref<{ x: number; y: number } | null>(null);
const skinRange = computed(() => masks.selected?.kind === "LOCAL_RETOUCH" && masks.selected.params.skinRange?.enabled ? masks.selected.params.skinRange : null);
const skinPoint = computed(() => skinDraft.value ?? (skinRange.value ? { x: skinRange.value.sampleX, y: skinRange.value.sampleY } : null));
function setSkinPoint(p: { x: number; y: number }) {
  masks.change(l => { if (l.kind === "LOCAL_RETOUCH" && l.params.skinRange) { l.params.skinRange.sampleX = Math.max(0, Math.min(1,p.x)); l.params.skinRange.sampleY = Math.max(0, Math.min(1,p.y)); } });
}
function nudgeSkin(event: KeyboardEvent) {
  const delta: Record<string, [number, number]> = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] };
  const d = delta[event.key]; if (!d || !skinPoint.value || !maskMode.value || drag) return;
  event.preventDefault(); event.stopPropagation(); const step = event.shiftKey ? .01 : .001;
  setSkinPoint({ x: skinPoint.value.x + d[0]*step, y: skinPoint.value.y + d[1]*step });
}
const repairLayer = computed(() => {
  const selected = masks.selected;
  if (!isRepairLayer(selected)) return null;
  if (maskDraft.value?.kind === "RADIAL") {
    return repair.simple ? withRepairRange(selected, maskDraft.value) : { ...selected, mask: { ...maskDraft.value, kind: "RADIAL" as const } };
  }
  return selected;
});
const repairPoint = computed(() => repairDraft.value ?? (repairLayer.value ? repairSource(repairLayer.value) : null));
// Legacy offsets may lie outside the photo. Display their handle at the nearest
// edge, with a warning in EasyRepair; merely opening a recipe never normalizes it.
const repairHandlePoint = computed(() => repairPoint.value ? { x: Math.max(0, Math.min(1, repairPoint.value.x)), y: Math.max(0, Math.min(1, repairPoint.value.y)) } : null);
const repairTarget = computed(() => repairLayer.value ? repairCenter(repairLayer.value.mask) : null);
function sourceReady() {
  return !!doc.value?.originalUrl && !originalBroken.value && loadedOriginalUrl.value === new URL(doc.value.originalUrl, window.location.href).href;
}
function nudgeRepair(event: KeyboardEvent) {
  const directions: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const d = directions[event.key];
  if (!d || !maskMode.value || !repairPoint.value || !repairLayer.value || drag || !sourceReady()) return;
  event.preventDefault(); event.stopPropagation();
  const size = sourceDimensions(doc.value!.photo, originalSize.value), step = event.shiftKey ? 10 : 1;
  repair.setSource({ x: repairPoint.value.x + d[0] * step / size.width, y: repairPoint.value.y + d[1] * step / size.height });
}
function commitMaskRange(mask: SelectionMask) {
  if (repair.simple && isRepairLayer(masks.selected)) repair.setRange(mask);
  else masks.setRange(mask);
}
const reshapeDraft = ref<ManualControlPoint | null>(null);
const reshapeMode = computed(() => reshape.editing && editor.canEdit);
const targetMode = computed(() => shape.editing && !!shape.selected && editor.canEdit);
const targetGestureRevision = ref(0);
const reshapeSize = computed(() => doc.value ? sourceDimensions(doc.value.photo, originalSize.value) : originalSize.value);
const maskMode = computed(
  () => masks.editing && !!masks.selected && editor.canEdit,
);
const pendingStroke = ref<BrushStroke | null>(null);
const brushCursor = ref<{ x: number; y: number } | null>(null);
const brushMode = computed(() => maskMode.value && !masks.sampling && masks.selected?.mask.kind === "BRUSH");
const brushMoving = computed(() => ws.mode === "studio" && brushMode.value && masks.tool === "transform");
function selectBrushMove() {
  masks.tool = "transform";
  if (brushMoving.value) stage.value?.focus({ preventScroll: true });
}
const alphaBase = computed(() => masks.selected?.mask.kind === "ALPHA" ? masks.selected.mask : null);
const alphaMask = computed(() => { const mask = maskDraft.value ?? masks.selected?.mask; return mask?.kind === "ALPHA" ? mask : null; });
const probing = ref(false);
const probeCursor = ref<ProbePoint | null>(null);
const measuring = ref<ProbeBox | null>(null);
const measured = ref<ProbeBox | null>(null);
const visibleBox = computed(() => measuring.value ?? measured.value);
const alphaMoving = computed(() => !probing.value && maskMode.value && !!alphaMask.value && masks.canTransformAlpha && masks.alphaReady && masks.tool === "transform" && !masks.sampling);
const alphaDrawing = computed(() => !probing.value && maskMode.value && !!alphaMask.value && masks.canRefineAlpha && ((alphaMask.value?.version ?? 1) < 3 || masks.canTransformAlpha) && masks.alphaReady && !masks.sampling);
const brushDrawing = computed(() => (brushMode.value || alphaDrawing.value) && (masks.tool === "add" || masks.tool === "erase"));
const brushMask = computed(() => { const mask = maskDraft.value ?? masks.selected?.mask; return mask?.kind === "BRUSH" ? mask : null; });
const geometricMask = computed(() => { const mask = maskDraft.value ?? masks.selected?.mask; return mask && mask.kind !== "BRUSH" && mask.kind !== "POLYGON" && mask.kind !== "ALPHA" ? mask : null; });
const polygonMask = computed(() => { const mask = maskDraft.value ?? masks.selected?.mask; return mask?.kind === "POLYGON" ? mask : null; });
const brushOverlay = ref<InstanceType<typeof BrushOverlay> | null>(null);
const alphaOverlay = ref<InstanceType<typeof AlphaMaskOverlay> | null>(null);
const alphaReading = computed(() => {
  const point = brushCursor.value;
  if (!point || !alphaDrawing.value || !brushDrawing.value || space.value || !masks.showOverlay) return "—";
  const weight = alphaOverlay.value?.coverageAt(point.x, point.y);
  return weight == null ? "—" : (weight * 100).toFixed(1) + "%";
});
const brushReading = computed(() => {
  const point = brushCursor.value;
  if (!point || !brushMask.value || !brushDrawing.value || space.value || ws.mode !== "studio") return "—";
  const { width, height } = reshapeSize.value;
  const weight = brushCoverageAt(brushMask.value, width, height, point.x, point.y, pendingStroke.value);
  return weight === null ? "—" : (weight * 100).toFixed(1) + "%";
});
const cursorStyle = computed(() => {
  const scale = Math.max(.001, baseFit(true)) * zoom.value;
  const diameter = masks.brush.radius * Math.min(originalSize.value.width, originalSize.value.height) * scale * 2;
  return { left: (brushCursor.value?.x ?? 0) * 100 + "%", top: (brushCursor.value?.y ?? 0) * 100 + "%", width: diameter + "px", height: diameter + "px" };
});
const cropMode = computed(() => !!doc.value?.cropEditing);
const hasGeometry = computed(
  () => !!doc.value && geometryChanged(doc.value.draft),
);
const compare = computed(() =>
  faceMode.value || cropMode.value || maskMode.value || reshapeMode.value || targetMode.value || holdOriginal.value
    ? "original"
    : comparison.value === "split" && hasGeometry.value
      ? "side"
      : comparison.value,
);
const overlayReady = computed(() => !!doc.value && !resultBroken.value && compositionReady(doc.value.draft, doc.value.previewFraming, loadedResultUrl.value, doc.value.previewUrl));
const overlayMode = computed(() => overlays.editing && !!overlays.selected?.enabled && editor.canEdit && !faceMode.value && !maskMode.value && !reshapeMode.value && !targetMode.value && !cropMode.value && compare.value === "result" && overlayReady.value);
const currentQuality = computed(() => compare.value === "original" ? (doc.value?.originalUrl && !originalBroken.value ? "EXACT" : null) : loadedQuality.value);
const comparing = computed(() => compare.value !== "result");
// Each time the original pane opens it owns a fresh <img>, even for the same URL.
// Do not expose the provisional 1×1 fit as an editable coordinate system.
const originalReady = computed(sourceReady);
const canProbe = computed(() => ws.mode === "studio" && maskMode.value && !!alphaMask.value && originalReady.value
  && masks.alphaReady && masks.showOverlay && !masks.sampling);
const probeReading = computed(() => {
  const point = probeCursor.value;
  if (!point || space.value) return "移动查看坐标和透明度";
  const { width, height } = reshapeSize.value;
  const level = alphaOverlay.value?.coverageAt(point.x, point.y);
  if (level == null) return "等待预览采样";
  const x = Math.min(width - 1, Math.floor(point.x * width));
  const y = Math.min(height - 1, Math.floor(point.y * height));
  return `X ${x}  Y ${y}  α ${Math.round(level * 255)}/255`;
});
// Only scan the painted grid after release. Pointer movement is a single lookup.
const probeStats = computed(() => measured.value && alphaOverlay.value?.region(measured.value));
function setProbing(active: boolean) {
  if (active && (!canProbe.value || drag)) return;
  if (drag?.type === "probe") cancelDrag();
  probing.value = active;
  probeCursor.value = measured.value = measuring.value = null;
  brushCursor.value = null;
  if (active) stage.value?.focus({ preventScroll: true });
}
function hoverProbe(event: PointerEvent) {
  if (!originalImage.value || space.value || drag?.type === "pan") { probeCursor.value = null; return; }
  const p = cropPoint(event, false);
  probeCursor.value = p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 ? p : null;
}
watch(comparing, visible => { if (!visible) loadedOriginalUrl.value = ""; });
const viewWidth = computed(() =>
  compare.value === "side" ? size.value.width / 2 : size.value.width,
);
const baseFit = (original = false) => {
  const dimensions = original ? ((reshapeMode.value || targetMode.value) ? reshapeSize.value : originalSize.value) : resultSize.value;
  return Math.min(
    (viewWidth.value - 28) / dimensions.width,
    (size.value.height - 38) / dimensions.height,
  );
};
const fitScale = computed(() => Math.max(0.001, baseFit(compare.value === "original")));
const zoom = computed(() => fixedScale.value === null ? 1 : fixedScale.value / (fitScale.value * density.value));
const displayScale = computed(() => fitScale.value * zoom.value * density.value);
const zoomPercent = computed(() => Math.round(displayScale.value * 100));
const cropRect = computed(
  () =>
    cropDraft.value ??
    doc.value?.draft.framing?.crop ?? { x: 0, y: 0, width: 1, height: 1 },
);
function imageStyle(original = false) {
  const dimensions = original ? ((reshapeMode.value || targetMode.value) ? reshapeSize.value : originalSize.value) : resultSize.value;
  const scale = Math.max(0.001, baseFit(original)) * zoom.value;
  return {
    width: `${dimensions.width * scale}px`,
    height: `${dimensions.height * scale}px`,
    transform: `translate(calc(-50% + ${pan.value.x}px), calc(-50% + ${pan.value.y}px))`,
  };
}
const locateNotice = ref("");
watch([maskMode, () => masks.selectedId, () => doc.value?.generation, () => ws.mode, () => masks.showOverlay],
  () => { locateNotice.value = ""; }, { flush: "sync" });
async function locateMask() {
  if (ws.mode !== "studio") { fit(); return; }
  const layer = masks.selected;
  if (!layer || !maskMode.value || !originalReady.value || masks.drawingLasso || drag) return;
  masks.showOverlay = true;
  await nextTick();
  if (layer !== masks.selected || !maskMode.value || !originalReady.value || ws.mode !== "studio" || masks.drawingLasso || drag) return;
  const mask = layer.mask;
  const bounds = mask.kind === "ALPHA" ? alphaOverlay.value?.focusBounds()
    : mask.kind === "BRUSH" ? brushOverlay.value?.focusBounds() : shapeBounds(mask);
  const view = maskViewport(bounds ?? null, originalSize.value, size.value, density.value);
  brushCursor.value = null;
  if (view) {
    fixedScale.value = view.fixedScale;
    pan.value = view.pan;
    locateNotice.value = "";
  } else {
    fit();
    locateNotice.value = "预览中未找到可定位范围，已显示全图";
  }
  stage.value?.focus({ preventScroll: true });
}
function fit() {
  locateNotice.value = "";
  cancelDrag();
  fixedScale.value = null;
  pan.value = { x: 0, y: 0 };
}
function scaleTo(value: number, point = { x: 0, y: 0 }) {
  if (!Number.isFinite(value) || value <= 0) return;
  cancelDrag();
  const old = displayScale.value, next = Math.max(0.01, Math.min(30, value));
  pan.value = {
    x: point.x - ((point.x - pan.value.x) * next) / old,
    y: point.y - ((point.y - pan.value.y) * next) / old,
  };
  fixedScale.value = next;
}
function magnify(factor: number, point = { x: 0, y: 0 }) {
  scaleTo(displayScale.value * factor, point);
}
function retryCanvasPreview(target: "original" | "result") {
  stage.value?.focus({ preventScroll: true });
  void editor.retryPreview(target);
}
function wheel(event: WheelEvent) {
  if (!doc.value || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
  event.preventDefault();
  cancelDrag();
  const rect = stage.value!.getBoundingClientRect();
  const x = event.clientX - rect.left;
  magnify(Math.exp(-event.deltaY * 0.0015), {
    x:
      (compare.value === "side" ? x % viewWidth.value : x) -
      viewWidth.value / 2,
    y: event.clientY - rect.top - size.value.height / 2,
  });
}
function setZoom(event: Event) {
  const input = event.target as HTMLInputElement;
  scaleTo(Number(input.value) / 100);
  input.value = String(zoomPercent.value);
}
function currentImage(event: Event, original: boolean) {
  const image = event.target as HTMLImageElement;
  const expected = original ? originalElement.value : resultElement.value;
  const url = original ? doc.value?.originalUrl : doc.value?.previewUrl;
  // Keyed elements cannot deliver a late load/error into another photo or retry.
  if (!url || image !== expected || image.dataset.photoId !== doc.value?.photo.id ||
      (image.currentSrc || image.src) !== new URL(url, window.location.href).href) return null;
  return image;
}
function loadImage(event: Event, original: boolean) {
  const image = currentImage(event, original);
  if (!image || !image.naturalWidth || !image.naturalHeight) return;
  const value = { width: image.naturalWidth, height: image.naturalHeight };
  if (original) { originalSize.value = value; loadedOriginalUrl.value = image.currentSrc || image.src; }
  else if (doc.value) {
    if (compare.value !== "original") cancelDrag();
    resultSize.value = value; loadedResultUrl.value = doc.value.previewUrl; loadedQuality.value = doc.value.previewQuality;
  }
}
function failImage(event: Event, original: boolean) {
  if (!currentImage(event, original)) return;
  if (original) { cancelDrag(); originalBroken.value = true; loadedOriginalUrl.value = ""; }
  else {
    if (compare.value !== "original") cancelDrag();
    resultBroken.value = true; loadedResultUrl.value = ""; loadedQuality.value = null;
  }
}
function previewActual() {
  cancelDrag();
  fixedScale.value = 1;
  pan.value = { x: 0, y: 0 };
}
function focusToggle() {
  emit("update:focus", !props.focus);
  void nextTick().then(() => stage.value?.focus());
}
function splitKey(event: KeyboardEvent) {
  if (!plainNavigation(event)) return;
  const next = rangeKey(event.key, split.value, 0, 100, 2);
  if (next === null) return;
  event.preventDefault(); event.stopPropagation(); split.value = next;
}
function keyboard(event: KeyboardEvent) {
  if (!plainNavigation(event)) return;
  if (event.key === "Escape" && drag) { cancelDrag(); event.preventDefault(); event.stopPropagation(); return; }
  const target = event.target as HTMLElement;
  if (inputFocused(target))
    return;
  // Space belongs to the focused canvas. Descendant buttons retain their
  // native activation; a key held across a focus change must be pressed anew.
  if (event.code === "Space" && target === stage.value) {
    event.preventDefault();
    if (event.repeat && !space.value) return;
    if (!space.value) cancelDrag();
    space.value = true;
  }
  if (event.key === "Escape") {
    if (polygonOverlay.value?.fitting) { polygonOverlay.value.stopFit(); event.preventDefault(); event.stopPropagation(); return; }
    if (probing.value) { setProbing(false); event.preventDefault(); event.stopPropagation(); return; }
    if (objectSelection.hintTool) { objectSelection.setHintTool(null); event.preventDefault(); event.stopPropagation(); return; }
    cancelDrag();
    if (faceMode.value) faces.finishReview();
    else if (overlays.editing) overlays.finish();
    else if (reshapeMode.value) reshape.finish();
    else if (targetMode.value) shape.finish();
    else if (masks.drawingLasso) { /* the lasso overlay owns Escape while drawing */ }
    else if (maskMode.value) masks.finishEditing();
    else if (cropMode.value && doc.value) doc.value.cropEditing = false;
    else emit("update:focus", false);
  }
  if (target === stage.value) {
    if (!drag && !space.value && brushDrawing.value && masks.canFineRefineAlpha &&
        (event.code === "BracketLeft" || event.code === "BracketRight")) {
      event.preventDefault();
      const cursor = brushCursor.value;
      masks.stepBrushRadiusPixels((event.code === "BracketLeft" ? -1 : 1) * (event.shiftKey ? 10 : 1));
      // The settings watcher clears stale pointers. Here the image and tool are unchanged.
      brushCursor.value = cursor;
      return;
    }
    if ((alphaMoving.value || (brushMoving.value && originalReady.value)) && !drag && !space.value && doc.value) {
      const directions: Record<string, [number, number]> = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] };
      const direction = directions[event.key];
      if (direction) { event.preventDefault(); const n = event.shiftKey ? 10 : 1;
        if (brushMoving.value && !brushMask.value?.strokes.length) return;
        const dimensions = sourceDimensions(doc.value.photo, originalSize.value);
        if (!(dimensions.width > 0 && dimensions.height > 0)) return;
        nudgeMask("move", direction[0] * n / dimensions.width, direction[1] * n / dimensions.height); return; }
    }
    if (!doc.value) return;
    if (["0", "+", "=", "-"].includes(event.key)) {
      event.preventDefault();
      if (event.key === "0") fit();
      else magnify(event.key === "-" ? 1 / 1.2 : 1.2);
    }
    if (!drag && !maskMode.value && !cropMode.value && !faceMode.value && !overlays.editing && !reshapeMode.value && !targetMode.value) {
      const direction = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[event.key];
      if (direction) {
        event.preventDefault(); const step = event.shiftKey ? 120 : 40;
        pan.value = { x: pan.value.x + direction[0]! * step, y: pan.value.y + direction[1]! * step };
      }
    }
  }
}
function releaseKey(event: KeyboardEvent) {
  if (event.code === "Space") space.value = false;
}
function blur() {
  probeCursor.value = null;
  cancelDrag();
  brushCursor.value = null;
  space.value = false;
  holdOriginal.value = false;
}
let drag:
  | { type: "probe"; start: ProbePoint }
  | { type: "pan"; x: number; y: number; startX: number; startY: number }
  | { type: "crop"; x: number; y: number }
  | {
      type: "mask";
      x: number;
      y: number;
      photoId: string;
      generation: number;
      id: string;
      mask: SelectionMask;
      handle: MaskHandle;
    }
  | { type: "skin"; photoId: string; generation: number; id: string }
  | { type: "repair"; photoId: string; generation: number; id: string; start: { x: number; y: number }; source: { x: number; y: number } }
  | { type: "brush"; photoId: string; generation: number; id: string }
  | { type: "reshape"; photoId: string; generation: number; point: ManualControlPoint }
  | { type: "overlay" }
  | { type: "split" }
  | null = null;
let activePointerId: number | null = null;
function cropPoint(event: PointerEvent, clamp = true) {
  return imagePoint(event.clientX, event.clientY, originalImage.value!.getBoundingClientRect(), clamp);
}
function nudgeMask(handle: MaskHandle, dx: number, dy: number) {
  if (!maskMode.value || !masks.selected || drag) return;
  const mask = masks.selected.mask;
  if (mask.kind === "POLYGON" || (mask.kind === "ALPHA" && !masks.canTransformAlpha)) return;
  const next = mask.kind === "ALPHA" ? moveAlpha(mask, {x:0,y:0}, {x:dx,y:dy}) : mask.kind === "BRUSH" ? moveBrush(mask, { x: 0, y: 0 }, { x: dx, y: dy }) : transformedMask(mask, { x: 0, y: 0 }, { x: dx, y: dy }, handle);
  if (next) commitMaskRange(next);
}
function pointerDown(event: PointerEvent, isSplit = false) {
  if (compare.value === "original" && !originalReady.value) return;
  if (![0, 1].includes(event.button) || activePointerId !== null || !doc.value || (event.target as HTMLElement).closest(".canvas-message, .canvas-badges, .mask-canvas-tools")) return;
  const handle = (event.target as Element).closest<HTMLElement>("[data-overlay-handle]")?.dataset.overlayHandle as OverlayHandle | undefined;
  if (event.button === 1 || space.value) drag = { type: "pan", x: pan.value.x, y: pan.value.y, startX: event.clientX, startY: event.clientY };
  else if (probing.value) {
    hoverProbe(event);
    if (!probeCursor.value) return;
    drag = { type: "probe", start: probeCursor.value };
  }
  else if (faceMode.value && (event.target as Element).closest("[data-face-id]")) return;
  else if (isSplit) drag = { type: "split" };
  else if (overlayMode.value && handle && resultImage.value) {
    if (!overlays.beginTransform(handle, { x: event.clientX, y: event.clientY }, resultImage.value.getBoundingClientRect())) return;
    drag = { type: "overlay" };
  }
  else if (reshapeMode.value && !space.value && originalImage.value?.contains(event.target as Node)) {
    const target = (event.target as Element).closest<SVGElement>("[data-reshape-id]");
    const existing = target ? reshape.points.find(p => p.id === target.dataset.reshapeId) : reshape.selected;
    if (existing) reshape.select(existing.id);
    if (!existing && reshape.points.length >= 16) { reshape.message = "最多16个控制点，请先删除不需要的点。"; return; }
    const endpoint = !!(event.target as Element).closest('[data-reshape-handle="end"]');
    const start = endpoint && existing ? { x: existing.x, y: existing.y } : cropPoint(event);
    const point: ManualControlPoint = { id: existing?.id ?? "warp-" + crypto.randomUUID(), kind: "TRANSLATE", version: 1, enabled: existing?.enabled ?? true, ...start, dx: endpoint ? existing?.dx ?? 0 : 0, dy: endpoint ? existing?.dy ?? 0 : 0, radius: reshape.radius, strength: reshape.strength };
    drag = { type: "reshape", photoId: doc.value.photo.id, generation: doc.value.generation, point };
    reshapeDraft.value = point; reshape.message = "";
  }
  else if (maskMode.value && repairLayer.value && masks.selected && originalImage.value?.contains(event.target as Node) && sourceReady() && (masks.sampling || (event.target as Element).closest("[data-repair-sample]"))) {
    const start = cropPoint(event, false);
    // Explicit sampling chooses the clicked pixel even under the 28px source handle.
    // Outside sampling mode, preserve the grab offset so dragging does not jump.
    const source = !masks.sampling && (event.target as Element).closest("[data-repair-sample]") ? repairPoint.value! : start;
    drag = { type: "repair", photoId: doc.value.photo.id, generation: doc.value.generation, id: masks.selected.id, start, source };
    repairDraft.value = clampRepairSource(repairLayer.value.mask, source);
  }
  else if (maskMode.value && skinRange.value && masks.selected && originalImage.value?.contains(event.target as Node) && !originalBroken.value && loadedOriginalUrl.value === new URL(doc.value.originalUrl, window.location.href).href && (masks.sampling || (event.target as Element).closest("[data-skin-sample]"))) {
    drag = { type: "skin", photoId: doc.value.photo.id, generation: doc.value.generation, id: masks.selected.id };
    skinDraft.value = cropPoint(event);
  }
  else if (maskMode.value && !space.value && originalImage.value && masks.selected && originalImage.value.contains(event.target as Node) && (brushDrawing.value || brushMode.value || alphaMoving.value || masks.tool === "draw" || (event.target as Element).closest("[data-mask-handle]"))) {
    if (brushDrawing.value && (masks.selected.mask.kind === "BRUSH" || masks.selected.mask.kind === "ALPHA")) {
      const error = strokeCapacityError(masks.selected.mask, masks.layers, 1);
      if (error) { masks.message = error; return; }
      const p = cropPoint(event);
      drag = { type: "brush", photoId: doc.value.photo.id, generation: doc.value.generation, id: masks.selected.id };
      pendingStroke.value = { mode: visibleStrokeMode(masks.tool === "erase", masks.selected.mask.inverted), ...masks.brush, points: [[p.x, p.y]] };
      // Keep the current status until commit: clearing it here changes the strip
      // height, resizes the photo and cancels this newly captured gesture.
      brushCursor.value = p;
    } else {
      const handle: MaskHandle = (brushMode.value || alphaMoving.value) ? "move" : masks.tool === "draw" ? "draw" : (event.target as Element).closest<HTMLElement>("[data-mask-handle]")!.dataset.maskHandle as MaskHandle;
      const p = cropPoint(event, handle === "draw");
      drag = { type: "mask", handle, ...p, photoId: doc.value.photo.id, generation: doc.value.generation, id: masks.selected.id, mask: clone(masks.selected.mask) };
    }
  } else if (cropMode.value && !space.value && originalImage.value && editor.canEdit) {
    const p = cropPoint(event); drag = { type: "crop", ...p }; cropDraft.value = { ...p, width: .01, height: .01 };
  } else {
    if (overlays.editing) overlays.finish();
    drag = { type: "pan", x: pan.value.x, y: pan.value.y, startX: event.clientX, startY: event.clientY };
  }
  activePointerId = event.pointerId;
  stage.value?.setPointerCapture(event.pointerId);
  const handleButton = (event.target as Element).closest<HTMLButtonElement>(".mask-handle, [data-repair-sample]");
  if (handleButton) handleButton.focus({ preventScroll: true });
  else stage.value?.focus({ preventScroll: true });
  event.preventDefault();
}
function addBrushPoint(event: PointerEvent): boolean {
  const stroke = pendingStroke.value, mask = masks.selected?.mask;
  if (!stroke || !mask || (mask.kind !== "BRUSH" && mask.kind !== "ALPHA")) return false;
  const p = cropPoint(event);
  const points = appendBrushSample(stroke.points, [p.x, p.y]);
  if (points === stroke.points) return true;
  const error = strokeCapacityError(mask, masks.layers, points.length);
  if (error) { masks.message = error; cancelDrag(); return false; }
  stroke.points = points; return true;
}
function pointerMove(event: PointerEvent) {
  if (probing.value && (activePointerId === null || activePointerId === event.pointerId)) {
    hoverProbe(event);
    if (drag?.type === "probe") {
      measuring.value = probeBox(drag.start, cropPoint(event));
      return;
    }
  }
  if (brushDrawing.value && originalReady.value && originalImage.value && !space.value) {
    const p = cropPoint(event, false);
    brushCursor.value = p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 ? p : null;
  } else brushCursor.value = null;
  if (!drag || event.pointerId !== activePointerId) return;
  if (drag.type === "overlay") overlays.moveTransform({ x: event.clientX, y: event.clientY });
  if (drag.type === "pan") pan.value = { x: drag.x + event.clientX - drag.startX, y: drag.y + event.clientY - drag.startY };
  if (drag.type === "split") {
    const rect = stage.value!.getBoundingClientRect(); split.value = Math.max(0, Math.min(100, (event.clientX - rect.left) / rect.width * 100));
  }
  if (drag.type === "brush") {
    const samples = event.getCoalescedEvents?.() ?? [];
    for (const sample of samples.length ? samples : [event]) if (!addBrushPoint(sample)) break;
  }
  if (drag?.type === "reshape") {
    reshapeDraft.value = { ...drag.point, ...dragVector(drag.point, cropPoint(event, false), reshapeSize.value, drag.point.radius) };
  }
  if (drag?.type === "skin") skinDraft.value = cropPoint(event);
  if (drag?.type === "repair" && repairLayer.value) {
    const p = cropPoint(event, false);
    repairDraft.value = clampRepairSource(repairLayer.value.mask, { x: drag.source.x + p.x - drag.start.x, y: drag.source.y + p.y - drag.start.y });
  }
  if (drag?.type === "mask") {
    const end = cropPoint(event, drag.handle === "draw");
    const source = drag.mask;
    const next = source.kind === "POLYGON" ? null : source.kind === "ALPHA" ? moveAlpha(source, drag, end) : source.kind === "BRUSH" ? moveBrush(source, drag, end) : transformedMask(source, drag, end, drag.handle);
    if (next) maskDraft.value = next;
  }
  if (drag?.type === "crop") {
    const p = cropPoint(event);
    cropDraft.value = normalizeCrop({ x: Math.min(drag.x, p.x), y: Math.min(drag.y, p.y), width: Math.abs(p.x - drag.x), height: Math.abs(p.y - drag.y) });
  }
}
function cancelDrag() {
  measuring.value = null;
  targetGestureRevision.value++;
  overlays.cancelTransform();
  const pointerId = activePointerId;
  activePointerId = null; drag = null; repairDraft.value = null; skinDraft.value = null; cropDraft.value = null; maskDraft.value = null; pendingStroke.value = null; reshapeDraft.value = null;
  if (pointerId !== null && stage.value?.hasPointerCapture(pointerId)) stage.value.releasePointerCapture(pointerId);
}
function pointerUp(event: PointerEvent) {
  if (event.pointerId !== activePointerId) return;
  if (drag?.type === "probe") {
    measured.value = probeBox(drag.start, cropPoint(event));
    cancelDrag(); return;
  }
  if (drag?.type === "overlay") {
    if (overlayMode.value) overlays.commitTransform({ x: event.clientX, y: event.clientY });
    cancelDrag(); return;
  }
  if (drag?.type === "brush") addBrushPoint(event);
  if (drag?.type === "reshape" || drag?.type === "skin" || drag?.type === "repair" || drag?.type === "mask") pointerMove(event);
  const sample = skinDraft.value, repairSample = repairDraft.value;
  const finished = drag, stroke = pendingStroke.value, range = maskDraft.value, crop = cropDraft.value, point = reshapeDraft.value;
  cancelDrag();
  if (finished?.type === "skin" && sample && maskMode.value && skinRange.value && doc.value?.photo.id === finished.photoId && doc.value.generation === finished.generation && masks.selectedId === finished.id) {
    setSkinPoint(sample); masks.sampling = false; masks.message = "已更新取样点；点击查看处理结果可检查肤色约束。";
  }
  if (finished?.type === "repair" && repairSample && maskMode.value && repairLayer.value && sourceReady() && doc.value?.photo.id === finished.photoId && doc.value.generation === finished.generation && masks.selectedId === finished.id) {
    repair.setSource(repairSample);
  }
  if (finished?.type === "brush" || finished?.type === "mask") {
    if (!maskMode.value || doc.value?.photo.id !== finished.photoId || doc.value.generation !== finished.generation || masks.selectedId !== finished.id) return;
    if (finished.type === "brush" && stroke) masks.appendStroke(stroke, reshapeSize.value.width / reshapeSize.value.height);
    else if (finished.type === "mask" && range) commitMaskRange(range);
  }
  if (finished?.type === "reshape" && point && reshapeMode.value && doc.value?.photo.id === finished.photoId && doc.value.generation === finished.generation) reshape.commit(point);
  if (finished?.type === "crop" && crop) editor.crop(crop);
}
watch(() => ws.photoId, () => { cancelDrag(); fit(); comparison.value = "result"; loadedOriginalUrl.value = ""; loadedResultUrl.value = ""; loadedQuality.value = null; resultSize.value = { width: 1, height: 1 }; originalSize.value = { width: 1, height: 1 }; resultBroken.value = false; originalBroken.value = false; });
watch(() => doc.value?.previewUrl, () => {
  // Masks, brush, crop and reshape use the unchanged original image coordinates.
  // A result arriving in the background must not discard their captured gesture.
  if (compare.value !== "original") cancelDrag();
  resultBroken.value = false;
  if (!doc.value?.previewUrl) { loadedResultUrl.value = ""; loadedQuality.value = null; }
});
watch(() => overlays.viewRequest, () => { cancelDrag(); comparison.value = "result"; holdOriginal.value = false; void nextTick().then(() => stage.value?.focus({ preventScroll: true })); }, { flush: "sync" });
watch(() => [overlayMode.value, overlays.selectedId, doc.value?.generation, ws.photoId, ws.mode, compare.value, JSON.stringify(doc.value?.draft)], () => { if (drag?.type === "overlay") cancelDrag(); }, { flush: "sync" });
watch(() => doc.value?.originalUrl, () => {
  if (compare.value === "original") cancelDrag();
  originalBroken.value = false; loadedOriginalUrl.value = "";
});
watch(faceMode, () => { cancelDrag(); comparison.value = "result"; fit(); }, { flush: "sync" });
watch(() => [faceMode.value, doc.value?.originalUrl, originalBroken.value, loadedOriginalUrl.value], () => {
  faces.previewReady = !!faceMode.value && !originalBroken.value && !!doc.value?.originalUrl && loadedOriginalUrl.value === new URL(doc.value.originalUrl, window.location.href).href;
}, { flush: "sync" });
watch(cropMode, () => { cancelDrag(); fit(); });
watch([reshapeMode, targetMode], () => { cancelDrag(); comparison.value = "result"; holdOriginal.value = false; fit(); });
watch(() => overlays.editing, value => { if(value) shape.finish(); });
watch(() => [doc.value?.generation, doc.value?.basisId, ws.photoId, ws.mode, reshape.editing, reshape.selectedId, reshape.radius, reshape.strength, masks.editing, cropMode.value], () => { if (drag?.type === "reshape") cancelDrag(); }, { flush: "sync" });
watch(() => [ws.photoId, masks.selectedId, ws.mode, masks.drawingLasso], () => { showPolygonHandles.value = true; });
watch(() => [ws.photoId, masks.selectedId, ws.mode, maskMode.value, masks.drawingLasso,
  objectSelection.marking, objectSelection.busy, doc.value?.generation, doc.value?.basisId,
  JSON.stringify(polygonMask.value)], () => { selectedPolygonHole.value = null; }, { flush: "sync" });
watch(maskMode, () => { cancelDrag(); comparison.value = "result"; fit(); });
watch(() => [doc.value?.generation, doc.value?.basisId, ws.photoId, ws.mode, masks.selectedId, masks.tool, masks.editing, masks.sampling, JSON.stringify(skinRange.value), JSON.stringify(isRepairLayer(masks.selected) ? masks.selected : null), repair.active, masks.brush.radius, masks.brush.hardness, masks.brush.opacity, masks.alphaReady, masks.canRefineAlpha, masks.canTransformAlpha, masks.canFineRefineAlpha], () => {
  if (drag?.type === "mask" || drag?.type === "brush" || drag?.type === "skin" || drag?.type === "repair") cancelDrag(); brushCursor.value = null;
}, { flush: "sync" });
watch(() => [doc.value?.originalUrl, originalBroken.value, loadedOriginalUrl.value], () => { if (drag?.type === "repair") cancelDrag(); }, { flush: "sync" });
watch([canProbe, () => ws.photoId, () => masks.selectedId, () => masks.tool, () => doc.value?.generation,
  () => doc.value?.basisId, () => doc.value?.originalUrl], () => {
  if (probing.value) setProbing(false);
}, { flush: "sync" });
watch([zoom, pan, size, density], () => {
  if (drag?.type === "probe") cancelDrag();
  probeCursor.value = null;
}, { deep: true, flush: "sync" });
watch(density, (next, previous) => {
  // An in-flight pointer gesture belongs to the previous display geometry.
  cancelDrag();
  if (fixedScale.value !== null) pan.value = {
    x: pan.value.x * previous / next, y: pan.value.y * previous / next,
  };
}, { flush: "sync" });
function focusOut(event: FocusEvent) {
  const leavingCanvas = !stage.value?.contains(event.relatedTarget as Node);
  // Handles take focus during pointerDown; keep their captured gesture alive.
  if (leavingCanvas) cancelDrag();
  // Space belongs only to the stage, even when focus stays inside the canvas.
  if (event.target === stage.value || leavingCanvas) space.value = false;
}
onMounted(() => {
  resize = new ResizeObserver(entries => { const rect = entries[0]?.contentRect; cancelDrag(); if (rect) size.value = { width: rect.width, height: rect.height }; });
  if (stage.value) resize.observe(stage.value);
  window.addEventListener("keydown", keyboard);
  window.addEventListener("keyup", releaseKey);
  window.addEventListener("blur", blur);
  document.addEventListener("visibilitychange", blur);
});
onBeforeUnmount(() => {
  cancelDrag(); faces.previewReady = false; resize?.disconnect();
  window.removeEventListener("keydown", keyboard);
  window.removeEventListener("keyup", releaseKey);
  window.removeEventListener("blur", blur);
  document.removeEventListener("visibilitychange", blur);
});
</script>
<template>
  <section class="canvas-area" aria-label="照片画布" :data-canvas-backdrop="canvasView.backdrop">
        <div v-if="maskMode && repair.simple" class="mask-canvas-tools easy-repair-canvas-tools" aria-label="点状修补画布工具" @pointerdown.stop>
          <button data-testid="repair-canvas-draw" @click="repair.draw">重画范围</button>
          <button data-testid="repair-canvas-sample" :aria-pressed="masks.sampling" @click="repair.sample">选择取样点</button>
          <span class="mask-gesture-hint">{{ masks.tool === 'draw' ? '拖出小椭圆框住瑕疵' : masks.sampling ? '点击干净纹理取样' : '拖椭圆改范围 · 拖取样点换纹理' }} · Space / 中键平移</span>
        </div>
        <div v-else-if="maskMode" class="mask-canvas-tools" data-testid="canvas-mask-tools" aria-label="画布蒙版工具" @pointerdown.stop>
          <select aria-label="当前画布蒙版" :value="masks.selectedId" @change="masks.select(($event.target as HTMLSelectElement).value)"><option v-for="(layer, index) in masks.layers" :key="layer.id" :value="layer.id">{{ layerName(layer) }} {{ index + 1 }}{{ layer.enabled ? '' : ' · 已停用' }}</option></select>
          <template v-if="brushMode"><button aria-label="画布画笔添加" :aria-pressed="masks.tool === 'add'" @click="masks.tool = 'add'">画笔添加</button><button aria-label="画布橡皮擦" :aria-pressed="masks.tool === 'erase'" @click="masks.tool = 'erase'">橡皮擦</button><button aria-label="画布移动画笔蒙版" :aria-pressed="masks.tool === 'transform'" @click="selectBrushMove">移动</button></template>
          <template v-else-if="alphaMask"><button aria-label="画布补选模型蒙版" :disabled="!masks.canRefineAlpha || !masks.alphaReady" :aria-pressed="!probing && masks.tool === 'add'" @click="setProbing(false); masks.refineAlpha('add')">补选</button><button aria-label="画布擦除模型蒙版" :disabled="!masks.canRefineAlpha || !masks.alphaReady" :aria-pressed="!probing && masks.tool === 'erase'" @click="setProbing(false); masks.refineAlpha('erase')">擦除</button></template>
          <template v-else><button :aria-pressed="masks.tool === 'transform'" @click="masks.tool = 'transform'">移动 / 缩放</button><button :aria-pressed="masks.tool === 'draw' || masks.drawingLasso" @click="polygonMask ? masks.editPolygon() : (masks.tool = 'draw')">重画范围</button></template>
          <button v-if="alphaMask && masks.canTransformAlpha" aria-label="画布移动模型蒙版" :aria-pressed="!probing && masks.tool === 'transform'" @click="setProbing(false); masks.tool = 'transform'">移动选区</button><label><input type="checkbox" v-model="masks.showOverlay" />{{ '显示' + (alphaMask ? canvasView.inspectionView.label : brushMode ? canvasView.brushView.label : '橙色叠加') }}</label><label v-if="alphaMask && ws.mode === 'studio'" class="alpha-inspection-control"><span>蒙版视图</span><select aria-label="主体蒙版检查视图" data-testid="alpha-inspection" :value="canvasView.studioAlphaInspection" @change="canvasView.setAlphaInspection(($event.target as HTMLSelectElement).value)"><option v-for="view in inspectionViews" :key="view.value" :value="view.value">{{ view.label }}</option></select></label>
          <button v-if="alphaMask && ws.mode === 'studio'" data-testid="alpha-probe" :aria-pressed="probing" :disabled="!canProbe"
            :title="masks.showOverlay ? '拖框统计预览采样，Esc 退出' : '先勾选显示蒙版'" @click="setProbing(!probing)">{{ probing ? '退出取样' : '边缘取样' }}</button>
          <span v-if="!probing && alphaMask && ws.mode === 'studio' && (masks.tool === 'add' || masks.tool === 'erase')" class="brush-reading" data-testid="alpha-coverage" title="当前预览的有效覆盖率，包含原图透明度。放大后可检查细小边缘。">覆盖 {{ alphaReading }}</span>
          <template v-if="brushMode && ws.mode === 'studio'">
            <label class="alpha-inspection-control"><span>蒙版视图</span><select aria-label="画笔蒙版检查视图" data-testid="brush-inspection" :value="canvasView.brushInspection" @change="canvasView.setBrushInspection(($event.target as HTMLSelectElement).value)"><option v-for="view in inspectionViews" :key="view.value" :value="view.value">{{ view.label }}</option></select></label>
            <span v-if="brushDrawing" class="brush-reading" data-testid="brush-coverage" title="光标处的画笔选区覆盖率，按原图像素计算，不含原图自身的透明度">覆盖 {{ brushReading }}</span>
          </template>
          <button data-testid="locate-mask" :disabled="ws.mode === 'studio' && (!originalReady || masks.drawingLasso || (!!alphaMask && !masks.alphaReady))"
            :title="ws.mode === 'studio' ? '显示并居中当前蒙版，按 0 返回全图' : '返回全图'" @click="locateMask">定位蒙版</button><label v-if="polygonMask && ws.mode === 'studio' && !masks.drawingLasso"><input type="checkbox" v-model="showPolygonHandles" data-testid="polygon-show-handles" />显示控制点</label>
          <button v-if="polygonMask && ws.mode === 'studio' && !masks.drawingLasso && showPolygonHandles" type="button"
            data-testid="polygon-local-fit" :aria-pressed="!!polygonOverlay?.fitting" :disabled="!originalReady || objectSelection.busy || objectSelection.marking"
            title="点击外轮廓顶点，沿附近清晰边缘调整最多三个点。可撤销。" @click="polygonOverlay?.toggleFit()">局部贴边</button>
          <template v-if="polygonMask && masks.drawingLasso && ws.mode === 'studio'"><button :disabled="!polygonOverlay?.canFinish" @click="polygonOverlay?.finish()">闭合选区</button><button @click="polygonOverlay?.cancel()">取消</button></template><PolygonHoleTools v-if="polygonMask?.version === 2 && polygonMask.holes.length && ws.mode === 'studio' && !masks.drawingLasso" :mask="polygonMask" :photo-id="doc.photo.id" :layer-id="masks.selectedId" :selected="selectedPolygonHole" :disabled="!editor.canEdit || objectSelection.busy || objectSelection.marking" @select="selectedPolygonHole = $event" @fill="!objectSelection.busy && !objectSelection.marking && masks.fillPolygonHole($event)" /><span v-if="!probing" class="mask-gesture-hint"><span v-if="alphaMask && canvasView.alphaInspection !== 'overlay'" class="alpha-inspection-legend">{{ canvasView.inspectionView.legend }}</span>{{ (brushMode || alphaMask) ? (masks.tool === 'transform' ? (alphaMask ? (masks.canTransformAlpha ? '拖动整体移动 · 方向键 1px · Shift 10px' : '当前服务不支持移动') : brushMoving ? '拖动整体移动 · 方向键 1px · Shift 10px' : '拖动整体移动') : '松手完成一笔 · Esc 取消') : masks.tool === 'draw' ? '在照片上拖拽重画' : masks.tool === 'lasso' ? '拖一圈自动闭合或逐点单击勾边 · Enter 闭合 · Esc 取消' : polygonMask ? (polygonOverlay?.fitting ? '点外轮廓顶点贴边 · Esc 退出' : '拖顶点修边 · 拖中心移动') : '拖中心移动 · 拖控制点缩放' }} · Space 平移</span>
        </div>
    <div v-if="probing" class="probe-bar" data-testid="alpha-probe-readout">
      <span title="原图坐标从 0 开始。透明度按当前预览采样，包含原图透明度。">预览 · {{ probeReading }}</span>
      <span v-if="measuring">松开统计 · Esc 取消</span>
      <span v-else-if="measured" role="status" data-testid="alpha-probe-stats">
        <template v-if="probeStats?.samples">采样 {{ probeStats.samples }} · 非零 {{ probeStats.nonzero }} · 半透明 {{ probeStats.partial }}</template>
        <template v-else>{{ probeStats ? '框内无采样点，请放大或扩大范围' : '框选超出预览范围，请重新框选' }}</template>
      </span>
      <span v-else>拖框统计 · Space 平移 · Esc 退出</span>
    </div>
    <div ref="stage" data-workspace-region="canvas" class="canvas-stage" :class="{ 'crop-mode': (probing && !space) || reshapeMode || cropMode || (maskMode && (masks.tool === 'draw' || masks.sampling)), 'brush-drawing': brushDrawing && !space, 'brush-moving': (brushMode || alphaMoving) && masks.tool === 'transform' && !space, panning: space, 'side-by-side': compare === 'side' }" tabindex="0" role="group" :aria-label="probing ? '边缘取样，拖框统计预览，空格平移，Esc 退出' : brushMoving || alphaMoving ? '照片预览，方向键移动蒙版 1 个原图像素，按住 Shift 移动 10 个原图像素，0适应窗口' : maskMode ? '照片预览，滚轮或加减键缩放，空格加拖动平移，0适应窗口' : '照片预览，滚轮或加减键缩放，方向键平移，0适应窗口'" @wheel="wheel" @pointerdown="pointerDown($event)" @pointermove="pointerMove" @pointerup="pointerUp" @pointercancel="cancelDrag" @lostpointercapture="cancelDrag" @pointerleave="brushCursor = null; probeCursor = null" @focusout="focusOut">
      <div v-if="!ws.photoId" class="canvas-empty"><span class="empty-aperture"><Icon name="Aperture" :size="44" /></span><h2>照片，是这里的主角</h2><p>导入照片，或从图库中选择一张。</p><button class="primary" @click.stop="emit('import')"><Icon name="Upload" />导入照片</button><small>支持 JPEG / PNG / RAW · 每批最多 20 张</small></div>
      <div v-else-if="editor.loadErrors[ws.photoId]" class="canvas-empty"><Icon name="CircleAlert" :size="30" /><h2>暂时无法打开照片</h2><p>{{ editor.loadErrors[ws.photoId] }}</p><button @click.stop="editor.open(ws.photoId)">重试打开</button></div>
      <div v-else-if="!doc" class="canvas-empty"><Icon :name="ws.photoCache[ws.photoId]?.processingState === 'FAILED' ? 'CircleAlert' : 'LoaderCircle'" :size="30" :class="{ spin: ws.photoCache[ws.photoId]?.processingState !== 'FAILED' }" /><h2>{{ ws.photoCache[ws.photoId]?.displayName ?? '正在读取照片' }}</h2><p>{{ ws.photoCache[ws.photoId]?.processingState === 'FAILED' ? '照片解码失败，请在任务中心查看错误并重试。' : '等待图像解码完成后即可开始编辑。' }}</p><button @click.stop="emit('tasks')">查看任务</button></div>
      <template v-else>
        <div v-if="compare !== 'original'" class="image-pane result-pane" :class="{ 'right-pane': compare === 'side' }">
          <div v-if="doc.previewUrl && !resultBroken" ref="resultImage" class="image-transform canvas-transparency" :class="{ 'overlay-edit-image': overlayMode }" data-testid="result-image-frame" :style="imageStyle()"><img :key="doc.photo.id + doc.previewUrl" ref="resultElement" :data-photo-id="doc.photo.id" :src="doc.previewUrl" :alt="doc.photo.displayName + '，真实编辑预览'" draggable="false" @load="loadImage($event, false)" @error="failImage($event, false)" /><OverlayTransform v-if="overlayMode && overlays.selected" :layer="overlays.pending ?? overlays.selected" :width="parseFloat(imageStyle().width)" :height="parseFloat(imageStyle().height)" :pending="!!overlays.pending" /></div>
          <div v-else class="canvas-message"><Icon :name="resultBroken || doc.previewError ? 'CircleAlert' : 'LoaderCircle'" :class="{ spin: !resultBroken && !doc.previewError }" /><span role="status">{{ resultBroken ? '当前结果加载失败，请重新生成。' : doc.previewError || doc.previewState || '等待真实预览生成' }}</span><button v-if="doc.conflict" @click.stop="editor.resolveConflict()">解决预览冲突</button>
            <button v-else aria-label="重新生成当前结果" @click.stop="retryCanvasPreview('result')">重新生成</button></div>
          <span v-if="compare === 'side'" class="comparison-label">当前结果</span>
        </div>
        <div v-if="comparing" class="image-pane original-pane" :class="{ 'left-pane': compare === 'side', 'split-pane': compare === 'split' }" :style="compare === 'split' ? { clipPath: 'inset(0 ' + (100 - split) + '% 0 0)' } : {}">
          <div v-if="doc.originalUrl && !originalBroken" ref="originalImage" class="image-transform canvas-transparency" :class="{ 'mask-edit-image': faceMode || maskMode || reshapeMode || targetMode }" :data-testid="originalReady ? 'mask-image-frame' : undefined" :hidden="!originalReady" :style="imageStyle(true)">
            <ReshapeOverlay v-if="reshapeMode" :points="reshape.points" :selected-id="reshape.selectedId" :pending="reshapeDraft" :size="reshapeSize" />
            <img :key="doc.photo.id + doc.originalUrl" ref="originalElement" :data-photo-id="doc.photo.id" :src="doc.originalUrl" :alt="doc.photo.displayName + '，未编辑原始预览'" draggable="false" @load="loadImage($event, true)" @error="failImage($event, true)" />
            <ParametricOverlay v-if="targetMode && shape.selected" :key="doc.photo.id + shape.selected.id" :target="shape.selected" :size="reshapeSize" :panning="space" :revision="doc.generation + ':' + targetGestureRevision" @anchor="shape.anchor" />
            <FaceCandidateOverlay v-if="faceMode" :faces="faces.faces" :selected-ids="faces.selectedIds" :panning="space" @toggle="faces.toggle" />
            <BrushOverlay ref="brushOverlay" v-if="maskMode && brushMask" :mask="brushMask" :pending="pendingStroke" :show-overlay="masks.showOverlay" :source="originalElement" :inspection="canvasView.brushInspection" :aspect="reshapeSize.width / reshapeSize.height" />
            <MaskOverlay v-else-if="maskMode && geometricMask" :mask="geometricMask" :show-overlay="masks.showOverlay" :drawing="masks.tool === 'draw'" @nudge="nudgeMask" />
            <AlphaMaskOverlay ref="alphaOverlay" v-if="maskMode && alphaMask && alphaBase" :mask="alphaMask" :base-mask="alphaBase" :photo-id="doc.photo.id" :version="doc.photo.version" :basis-id="doc.basisId" :recipe="doc.draft" :source-url="doc.originalUrl" :pending="pendingStroke" :show-overlay="masks.showOverlay" :inspection="canvasView.alphaInspection" :aspect="reshapeSize.width / reshapeSize.height" :source-width="reshapeSize.width" :source-height="reshapeSize.height" :fine="masks.canFineRefineAlpha && masks.brush.radius < .002" :view-key="JSON.stringify([zoom, pan, size, density])" @ready="masks.alphaReady = $event" />
            <div v-if="probing && visibleBox" aria-hidden="true" class="probe-box" data-testid="alpha-probe-box"
              :style="{ left: visibleBox.left * 100 + '%', top: visibleBox.top * 100 + '%', width: (visibleBox.right - visibleBox.left) * 100 + '%', height: (visibleBox.bottom - visibleBox.top) * 100 + '%' }" />
            <PolygonSelectionOverlay ref="polygonOverlay" external-controls :allow-local-fit="ws.mode === 'studio' && originalReady && !objectSelection.busy && !objectSelection.marking" :show-handles="showPolygonHandles" :selected-hole="selectedPolygonHole" v-if="maskMode && polygonMask" :key="doc.photo.id + masks.selectedId" :revision="[doc.generation, doc.basisId, zoom, pan.x, pan.y, size.width, size.height, density].join(':')" :mask="polygonMask" :image-url="doc.originalUrl" :drawing="masks.drawingLasso" :tolerance="masks.drawingSettings.tolerance" :show-overlay="masks.showOverlay" :auto-close="ws.mode === 'creative' || objectSelection.marking" :panning="space" data-testid="polygon-selection" @commit="masks.setPolygon" @update="masks.setPolygon" @cancel="masks.cancelLasso()" />
            <ObjectHintOverlay v-if="maskMode && polygonMask && ws.mode === 'studio' && !masks.drawingLasso && (objectSelection.hints.length || objectSelection.marking)" :stroke-enabled="objectSelection.hintStroke" :radius="objectSelection.hintRadius" :kind="objectSelection.hintTool" @stroke="objectSelection.addHintStroke" @reject="objectSelection.error = $event" :hints="objectSelection.hints" :active="objectSelection.marking" :editable="objectSelection.canMark" :selected="objectSelection.selectedHintIndex" :panning="space" :width="reshapeSize.width" :height="reshapeSize.height" :revision="[doc.photo.id, masks.selectedId, doc.generation, doc.basisId, zoom, pan.x, pan.y, size.width, size.height, density].join(':')" @add="objectSelection.addHint" @select="objectSelection.selectHint" @move="objectSelection.updateHint" @remove="objectSelection.removeHint" @focus-canvas="stage?.focus({ preventScroll: true })" />
            <button v-if="!probing && maskMode && skinPoint" class="skin-sample-handle" data-skin-sample="true" aria-label="移动肤色取样点" :style="{ left: skinPoint.x*100+'%', top: skinPoint.y*100+'%' }" @keydown="nudgeSkin"><span aria-hidden="true">⊙</span><span class="skin-sample-label">取样</span></button>
            <template v-if="maskMode && repairLayer && repairPoint && repairTarget && repairHandlePoint && masks.tool !== 'draw'">
              <svg class="repair-source-guide" data-testid="repair-source-guide" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
                <line :x1="repairTarget.x*1000" :y1="repairTarget.y*1000" :x2="repairPoint.x*1000" :y2="repairPoint.y*1000" />
                <ellipse :cx="repairPoint.x*1000" :cy="repairPoint.y*1000" :rx="(repairLayer.mask.x2-repairLayer.mask.x1)*500" :ry="(repairLayer.mask.y2-repairLayer.mask.y1)*500" />
              </svg>
              <button class="repair-source-handle" data-repair-sample="true" data-testid="repair-source" aria-label="移动修补取样点" title="拖动选择干净纹理；方向键移动1原图像素，Shift移动10像素" :style="{ left: repairHandlePoint.x*100+'%', top: repairHandlePoint.y*100+'%' }" @keydown="nudgeRepair"><span aria-hidden="true">⊙</span><span class="repair-source-label">取样</span></button>
            </template>
            <div v-if="brushDrawing && brushCursor && !space" class="brush-cursor" :class="{ erasing: masks.tool === 'erase' }" :style="cursorStyle" data-testid="brush-cursor" aria-hidden="true"><i :style="{ width: masks.brush.hardness * 100 + '%', height: masks.brush.hardness * 100 + '%' }"></i></div>
            <div v-if="cropMode" class="crop-box" :style="{ left: cropRect.x * 100 + '%', top: cropRect.y * 100 + '%', width: cropRect.width * 100 + '%', height: cropRect.height * 100 + '%' }"><i class="third vertical a"></i><i class="third vertical b"></i><i class="third horizontal a"></i><i class="third horizontal b"></i><span v-for="corner in ['tl', 'tr', 'bl', 'br']" :key="corner" class="crop-corner" :class="corner"></span></div>
          </div>
          <div v-else class="canvas-message"><Icon :name="originalBroken || doc.originalPreviewError ? 'CircleAlert' : doc.originalPreviewState ? 'LoaderCircle' : 'Image'" :class="{ spin: !!doc.originalPreviewState && !originalBroken }" /><span role="status">{{ originalBroken ? '原始预览加载失败，请重新生成。' : doc.originalPreviewError || doc.originalPreviewState || '原始预览尚未就绪' }}</span><button v-if="!doc.conflict" aria-label="重新生成原始预览" @click.stop="retryCanvasPreview('original')">重新生成</button></div>
          <div v-if="doc.originalUrl && !originalBroken && !originalReady" class="canvas-message" role="status">
            <Icon name="LoaderCircle" class="spin" /><span>正在加载原始预览…</span>
          </div>
          <span v-if="locateNotice && maskMode" class="comparison-label" role="status">{{ locateNotice }}</span>
          <span v-else class="comparison-label">{{ faceMode ? '人脸候选 · 完整原构图' : targetMode ? '参数锚点 · 完整原构图' : reshapeMode ? '手动液化 · 完整原构图 / 原始预览' : maskMode ? '手动选区 · 完整原构图' : cropMode ? '原始构图 · 拖拽框选' : '原始预览' }}</span>
        </div>
        <button v-if="compare === 'split'" class="comparison-divider" :style="{ left: split + '%' }" role="slider" aria-label="原图与结果分割线" :aria-valuenow="Math.round(split)" :aria-valuemin="0" :aria-valuemax="100" @pointerdown.stop="pointerDown($event, true)" aria-orientation="horizontal" :aria-valuetext="`原图 ${Math.round(split)}%，当前结果 ${100 - Math.round(split)}%`" @keydown="splitKey"><span><Icon name="Columns2" :size="14" /></span></button>

      </template>
    </div>
    <div v-if="doc" class="canvas-badges" data-testid="canvas-status-strip"><span v-if="faceMode">点击人脸框多选 · 在柔肤面板确认创建 · Space / 中键平移</span><button v-if="faceMode" @click.stop="faces.finishReview">结束候选查看</button><span v-if="overlays.editing && !comparing" data-testid="overlay-canvas-status">{{ overlayReady ? '内容框 · 拖中心移动 · 拖角缩放 · 拖圆点旋转 · Esc 取消 · Space / 中键平移' : '等待当前构图预览，暂不可调整图层' }}</span><button v-if="overlays.editing" @click.stop="overlays.finish">完成画布调整</button><span v-if="targetMode" data-testid="canvas-parametric-status">拖动编号锚点校准 · 方向键 1px · Shift 10px · Space 平移</span><button v-if="targetMode" @click.stop="shape.finish">完成锚点校准，查看结果</button><span v-if="reshapeMode" data-testid="canvas-reshape-status">{{ reshape.message || (reshape.strength === 0 ? '强度0% · 仅记录控制点' : '拖终点调整 · Esc 取消 · Space 平移') }}</span><button v-if="reshapeMode" @click.stop="reshape.finish">完成液化，查看结果</button><span v-if="maskMode && polygonMask && polygonOverlay?.hint" role="status" aria-live="polite" data-testid="canvas-polygon-status">{{ polygonOverlay.hint }}</span><span v-else-if="maskMode && masks.message" role="status" data-testid="canvas-mask-status">{{ masks.message }}</span><button v-if="maskMode" @click.stop="masks.finishEditing()">完成范围编辑，查看结果</button><span v-if="doc.previewState && !maskMode && !reshapeMode && !targetMode"><Icon name="LoaderCircle" :size="12" class="spin" />{{ doc.previewState }}（{{ doc.requestedPreviewQuality === 'FAST' ? '快速' : '精确' }}） · 画面为上一份结果</span>
      <template v-else-if="(doc.previewError || doc.conflict) && (compare === 'original' || (doc.previewUrl && !resultBroken))">
        <span class="text-error" role="alert">{{ doc.previewError || '照片版本已变更' }}{{ compare !== 'original' ? ' · 当前结果为上一次成功的预览' : '' }}</span>
        <button v-if="doc.conflict" @click.stop="editor.resolveConflict()">解决预览冲突</button>
        <button v-else @click.stop="retryCanvasPreview('result')">重试预览</button>
      </template>
      <span v-if="comparison === 'split' && hasGeometry">构图已变化，已使用并排比较</span></div>
    <div v-if="doc" class="preview-quality-note" data-testid="preview-quality-note">{{ doc.photo.isRaw ? 'RAW 保留精确计算；快速请求暂按精确工作分辨率处理。' : '快速为近似草稿；含透明像素的原图裁剪时保留原尺寸计算。精确按原尺寸处理后缩小。' }}</div>
    <div class="canvas-toolbar">
      <div class="zoom-controls"><button class="icon-button" aria-label="缩小" :disabled="!doc" @click="magnify(1 / 1.2)"><Icon name="ZoomOut" :size="15" /></button><label class="zoom-value"><input :value="zoomPercent" type="number" min="1" max="3000" aria-label="预览缩放百分比" :disabled="!doc" @change="setZoom" /><span>%</span></label><button class="icon-button" aria-label="放大" :disabled="!doc" @click="magnify(1.2)"><Icon name="ZoomIn" :size="15" /></button><button class="text-tool" :disabled="!doc" @click="fit">适应</button><button class="text-tool preview-100" :disabled="!doc" title="预览图像像素与屏幕像素对应；不是原始文件的100%细节" @click="previewActual">预览100%</button></div>
      <div v-if="doc" class="preview-quality-controls"><span v-if="doc.draft.detail.clarityMethod === 'CLARITY_PROTECTED_V1' && doc.draft.detail.clarity > 0" data-testid="protected-clarity-preview-note">保护细节 · 原尺寸计算</span><span v-if="(doc.draft.detail.colorDenoise?.amount ?? 0) > 0" data-testid="color-denoise-preview-note">彩色降噪 · 原尺寸计算</span><span v-if="doc.draft.detail.superResolution.enabled" data-testid="super-resolution-preview-note">2×超分 · 全尺寸精确处理</span><select data-testid="preview-quality" aria-label="草稿预览质量" :value="doc.draftPreviewQuality" :disabled="!editor.canEdit" @change="editor.setPreviewQuality(($event.target as HTMLSelectElement).value as PreviewQuality)"><option value="FAST">快速草稿</option><option value="EXACT">精确草稿</option></select><span data-testid="preview-quality-current">当前：{{ currentQuality === 'FAST' ? '快速' : currentQuality === 'EXACT' ? '精确' : '等待图像' }}</span></div>
      <div class="compare-tools"><label v-if="ws.mode === 'studio'" class="canvas-backdrop-control" title="仅用于预览透明区域，不改变照片或导出背景"><span>检查底色</span><select data-testid="canvas-backdrop" aria-label="透明区域检查底色，仅影响预览" :value="canvasView.studioBackdrop" :disabled="!doc" @change="canvasView.setBackdrop(($event.target as HTMLSelectElement).value)"><option v-for="option in canvasBackdrops" :key="option.value" :value="option.value">{{ option.label }}</option></select></label><button class="text-tool hold-original" :disabled="!doc?.originalUrl" @pointerdown="holdOriginal = true" @pointerup="holdOriginal = false" @pointerleave="holdOriginal = false" @pointercancel="holdOriginal = false" @keydown.space.prevent.stop="holdOriginal = true" @keyup.space.prevent.stop="holdOriginal = false" @keydown.enter.prevent.stop="holdOriginal = true" @keyup.enter.prevent.stop="holdOriginal = false" @blur="holdOriginal = false">按住原图</button><select v-model="comparison" aria-label="对比布局" :disabled="!doc || faceMode || cropMode || maskMode || reshapeMode || targetMode"><option value="result">当前结果</option><option value="original">原始预览</option><option value="split">左右分割</option><option value="side">前后并排</option></select><button class="icon-button" :disabled="!editor.canEdit" aria-label="顺时针旋转照片90度" @click="editor.rotate"><Icon name="RotateCw" :size="15" /></button><button class="icon-button" :aria-label="focus ? '退出专注预览' : '全屏专注预览'" :aria-pressed="focus" @click="focusToggle"><Icon :name="focus ? 'Minimize' : 'Maximize'" :size="15" /></button></div>
    </div>
  </section>
</template>

<style scoped>
.canvas-transparency { background: var(--canvas-checker); background-size: 18px 18px; }
.canvas-area { --canvas-checker: conic-gradient(#c8c8c8 25%, #eee 0 50%, #c8c8c8 0 75%, #eee 0); }
.canvas-area[data-canvas-backdrop="white"] { --canvas-checker: #fff; }
.canvas-area[data-canvas-backdrop="gray"] { --canvas-checker: #808080; }
.canvas-area[data-canvas-backdrop="black"] { --canvas-checker: #000; }
.probe-box { position: absolute; z-index: 7; pointer-events: none; border: 1px dashed white; outline: 1px solid #131313; box-shadow: inset 0 0 0 1px #131313; }
.probe-bar { display: flex; flex-wrap: wrap; justify-content: center; gap: 2px 16px; padding: 5px 8px; background: var(--surface-2); color: var(--text); font: 11px/16px ui-monospace, monospace; font-variant-numeric: tabular-nums; }
/* A changing label must never resize the stage and cancel the active pointer. */
.probe-bar span { flex: 0 0 min(100%, 32em); line-height: 18px; height: 18px; text-align: center; white-space: nowrap; overflow-x: auto; scrollbar-width: none; }
.probe-bar span:first-child { flex-basis: min(100%, 23em); color: #ffbf82; }
.alpha-inspection-control { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.alpha-inspection-legend { margin-right: 8px; }
.canvas-backdrop-control { display: flex; align-items: center; gap: 2px; white-space: nowrap; font-size: 10px; color: var(--muted); }
.canvas-toolbar .canvas-backdrop-control select { width: 65px; color: var(--text); }
.repair-source-guide { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; z-index: 6; overflow: hidden; }
.repair-source-guide line, .repair-source-guide ellipse { fill: none; stroke: white; stroke-width: 1.5; stroke-dasharray: 4 3; vector-effect: non-scaling-stroke; filter: drop-shadow(0 1px 1px #000); }
.repair-source-handle { position: absolute; transform: translate(-50%, -50%); z-index: 8; width: 28px; height: 28px; padding: 0; border: 2px solid white; border-radius: 50%; background: #292929; color: white; box-shadow: 0 0 0 1px #111; cursor: crosshair; touch-action: none; font-size: 22px; line-height: 22px; pointer-events: auto; }
.repair-source-handle:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.repair-source-label { position: absolute; left: 29px; top: 2px; padding: 2px 5px; white-space: nowrap; background: #292929; color: white; border-radius: 3px; font-size: 10px; line-height: 16px; pointer-events: none; }
.easy-repair-canvas-tools > * { background: #fffffff2; color: #353535; border-color: #2223; }
.easy-repair-canvas-tools .mask-gesture-hint { background: #fffffff2; color: #535353; }
.skin-sample-handle { position: absolute; transform: translate(-50%,-50%); z-index: 8; width: 28px; height: 28px; padding: 0; border: 2px solid white; border-radius: 50%; background: #282828; color: white; box-shadow: 0 0 0 1px #111; cursor: crosshair; touch-action: none; font-size: 22px; line-height: 22px; pointer-events: auto; }
.skin-sample-label { position: absolute; left: 29px; top: 2px; padding: 2px 5px; white-space: nowrap; background: #282828; color: white; border-radius: 3px; font-size: 10px; line-height: 16px; pointer-events: none; }
</style>
