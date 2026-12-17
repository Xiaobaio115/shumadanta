<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { PolygonMask } from "../api/types";
import { fitLocalEdge } from "../domain/local-edge";
import { maskError } from "../domain/mask-validation";
import { movePolygonMask, polygonMaskPath, polygonRingPath, withPolygonContours, type PolygonRing } from "../domain/polygon-geometry";
import { plainNavigation } from "../domain/keyboard-navigation";
import { nudgePolygonKeyboard, polygonKeyboardStep, samePolygonContours, type PolygonKeyboardTarget } from "../domain/polygon-keyboard";
import { inputFocused } from "../domain/overlay-transform";
import {
  EDGE_MAP_MAX_EDGE,
  atLassoStart,
  buildEdgeMap,
  clamp01,
  closesOnRelease,
  polygonCentroid,
  simplifyPath,
  snapPoint,
  type EdgeMap,
} from "../domain/smart-selection";

const props = withDefaults(defineProps<{
  mask: PolygonMask | null;
  imageUrl: string;
  drawing: boolean;
  tolerance: number;
  autoClose?: boolean;
  showOverlay?: boolean;
  showHandles?: boolean;
  allowLocalFit?: boolean;
  selectedHole?: number | null;
  externalControls?: boolean;
  panning?: boolean;
  revision?: string;
}>(), { autoClose: false, showOverlay: true, showHandles: true, externalControls: false, panning: false });
const emit = defineEmits<{ commit: [points: [number, number][]]; update: [points: [number, number][], holes?: PolygonRing[]]; cancel: [] }>();

const svg = ref<SVGSVGElement>();
const displaySize = ref({ width: 0, height: 0 });
let resize: ResizeObserver | undefined;

function measureDisplaySize() {
  const rect = svg.value?.getBoundingClientRect();
  if (!rect) return;
  const valid = rect.width > 0 && rect.height > 0
    && Number.isFinite(rect.width) && Number.isFinite(rect.height)
    && Number.isFinite(1000 / rect.width) && Number.isFinite(1000 / rect.height);
  const width = valid ? rect.width : 0, height = valid ? rect.height : 0;
  if (width !== displaySize.value.width || height !== displaySize.value.height) {
    displaySize.value = { width, height };
  }
}
function handleTransform(point: [number, number]) {
  const x = point[0] * 1000, y = point[1] * 1000;
  const { width, height } = displaySize.value;
  // Keep normalized centers; cancel each viewBox axis scale so radii are CSS px.
  // The 1.5px stroke adds to the 12/22px diameter, including keyboard focus.
  // Collapse unmeasured handles safely until the first nonzero layout arrives.
  return `translate(${x} ${y}) scale(${width ? 1000 / width : 0} ${height ? 1000 / height : 0}) translate(${-x} ${-y})`;
}
onMounted(() => {
  if (!svg.value) return;
  measureDisplaySize();
  // Only handle transforms change: the observed SVG layout stays untouched.
  resize = new ResizeObserver(measureDisplaySize);
  resize.observe(svg.value);
});
const draft = ref<[number, number][]>([]);
const local = ref<[number, number][]>([]);
const localHoles = ref<PolygonRing[]>([]);
const edgeMap = ref<EdgeMap | null>(null);
const hint = ref("");
const fitting = ref(false);
let sample: [number, number] | null = null;
let mode: "idle" | "draw" | "fit" | "vertex" | "move" = "idle";
let vertexIndex = -1;
let holeIndex = -1;
let moveOrigin: { mask: PolygonMask; point: { x: number; y: number } } | null = null;
let last: { x: number; y: number } | null = null;
let lastClient: { x: number; y: number } | null = null;
let gestureMoved = 0;
let gestureScale = 1;
let url = "";
let pointerId: number | null = null;
let gestureFrame: { x: number; y: number; width: number; height: number; viewportWidth: number; viewportHeight: number } | null = null;
let previousDraft: [number, number][] = [];
const copyPoints = (points: [number, number][]) => points.map(p => [...p] as [number, number]);

const uid = `poly-${crypto.randomUUID()}`;
const displayPoints = computed(() => (props.drawing ? draft.value : local.value));
const svgPoints = computed(() => displayPoints.value.map(p => `${p[0] * 1000},${p[1] * 1000}`).join(" "));
const centroid = computed(() => polygonCentroid(displayPoints.value));
const displayHoles = computed(() => props.drawing
  ? props.mask?.version === 2 ? props.mask.holes : [] : localHoles.value);
const inspectedHoleCenter = computed(() => {
  const index = props.selectedHole;
  if (props.drawing || index == null || !Number.isInteger(index)) return null;
  const ring = displayHoles.value[index];
  return ring?.length ? polygonCentroid(ring) : null;
});
const displayMask = computed(() => props.mask
  ? withPolygonContours(props.mask, displayPoints.value, displayHoles.value) : null);
const fillPath = computed(() => displayMask.value ? polygonMaskPath(displayMask.value) : "");
const editable = computed(() => props.showHandles && !!props.mask && !props.drawing && !props.autoClose && displayPoints.value.length > 2);
const keyboardHelp = "Tab 切换顶点或整体移动手柄；方向键移动 1 个显示画布像素，Shift + 方向键移动 10 像素。顶点越界或造成无效轮廓时不提交；整体移动到边界时停止。";

function handleLabel(target: PolygonKeyboardTarget): string {
  if (target.kind === "move") return "整体移动选区";
  return (target.hole === undefined ? "外轮廓" : `内轮廓 ${target.hole + 1} `) + `顶点 ${target.index + 1}`;
}
function focusHandle(target: PolygonKeyboardTarget) {
  hint.value = handleLabel(target) + (fitting.value ? " · Enter 贴边，Esc 退出" : " · 方向键 1px，Shift 10px");
}
function editKey(event: KeyboardEvent, target: PolygonKeyboardTarget) {
  if (!editable.value || props.panning || mode !== "idle" || event.target !== event.currentTarget || inputFocused(event.target)) return;
  if (fitting.value && event.key === "Enter" && plainNavigation(event) && target.kind === "vertex" && target.hole === undefined) {
    event.preventDefault(); event.stopPropagation();
    if (!event.repeat) fitAt(target.index);
    return;
  }
  const step = polygonKeyboardStep(event), frame = svg.value?.getBoundingClientRect();
  if (!step || !frame || !displayMask.value) return;
  // Handle locally before the window's canvas navigation and global shortcuts.
  // Repeated arrows are deliberate individual edits; Enter/Escape stay with drawing.
  event.preventDefault(); event.stopPropagation();
  const result = nudgePolygonKeyboard(displayMask.value, target, step, frame);
  if (result.kind !== "updated") { hint.value = result.message; return; }
  local.value = copyPoints(result.mask.points);
  localHoles.value = result.mask.version === 2 ? result.mask.holes.map(copyPoints) : [];
  emit("update", copyPoints(local.value), result.mask.version === 2 ? localHoles.value.map(copyPoints) : undefined);
  const ring = target.kind === "vertex" && target.hole !== undefined && result.mask.version === 2
    ? result.mask.holes[target.hole]! : result.mask.points;
  const point = ring[target.kind === "vertex" ? target.index : 0]!;
  hint.value = `${handleLabel(target)}已调整；${target.kind === "move" ? "外轮廓起点" : "当前位置"} X ${(point[0] * 100).toFixed(2)}%，Y ${(point[1] * 100).toFixed(2)}%。${result.clamped ? "已到画布边界。" : ""}`;
}

watch(() => props.mask, (next, previous) => {
  stopFit();
  cancelGesture();
  if ((next?.version === 2 ? next.holes.length : 0) !== (previous?.version === 2 ? previous.holes.length : 0)) hint.value = "";
}, { immediate: true, deep: true, flush: "sync" });

watch(() => props.imageUrl, () => { url = ""; edgeMap.value = null; stopFit(); }, { flush: "sync" });
watch(() => [props.imageUrl, props.drawing, props.tolerance > 0, fitting.value], () => {
  if (fitting.value || (props.drawing && props.tolerance > 0)) void prepareEdges();
}, { immediate: true });
// Tool hints can reflow the canvas. A resize cancels the active pointer gesture,
// but must not disarm a tool that is still waiting for its first click.
watch(() => props.allowLocalFit && editable.value, enabled => { if (!enabled) stopFit(); }, { flush: "sync" });

// Interruptions never turn a half gesture into a recipe edit.
watch(() => [props.revision, props.panning, props.showHandles, props.tolerance, props.imageUrl, props.autoClose], cancelGesture, { flush: "sync" });
watch(() => props.autoClose, () => { hint.value = ""; });
watch(() => props.drawing, active => {
  cancelGesture();
  draft.value = [];
  local.value = props.mask ? copyPoints(props.mask.points) : [];
  hint.value = active ? "沿物体边缘拖一圈会自动闭合；也可以逐点单击勾出多边形" : "";
}, { immediate: true, flush: "sync" });
window.addEventListener("keydown", keys);
window.addEventListener("blur", cancelGesture);
window.addEventListener("resize", cancelGesture);
onBeforeUnmount(() => {
  resize?.disconnect();
  resize = undefined;
  cancelGesture();
  window.removeEventListener("keydown", keys);
  window.removeEventListener("blur", cancelGesture);
  window.removeEventListener("resize", cancelGesture);
});

function resetGesture() {
  const pointer = pointerId;
  pointerId = null; gestureFrame = null; mode = "idle"; vertexIndex = -1; holeIndex = -1; moveOrigin = null; last = null; lastClient = null;
  if (pointer !== null && svg.value?.hasPointerCapture(pointer)) svg.value.releasePointerCapture(pointer);
}
function cancelGesture() {
  if (mode === "draw") draft.value = copyPoints(previousDraft);
  local.value = props.mask ? copyPoints(props.mask.points) : [];
  localHoles.value = props.mask?.version === 2 ? props.mask.holes.map(copyPoints) : [];
  resetGesture();
}
function capture(event: PointerEvent) {
  if (!fitting.value) hint.value = "";
  pointerId = event.pointerId;
  const rect = svg.value!.getBoundingClientRect();
  gestureFrame = { x: rect.x, y: rect.y, width: rect.width, height: rect.height, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight };
  previousDraft = copyPoints(draft.value);
  svg.value?.closest<HTMLElement>(".canvas-stage")?.focus({ preventScroll: true });
  svg.value?.setPointerCapture(event.pointerId);
}
function frameChanged() {
  if (!gestureFrame || !svg.value) return true;
  const rect = svg.value.getBoundingClientRect(), saved = gestureFrame;
  return window.innerWidth !== saved.viewportWidth || window.innerHeight !== saved.viewportHeight
    || (["x", "y", "width", "height"] as const).some(key => Math.abs(rect[key] - saved[key]) > .01);
}
function keys(event: KeyboardEvent) {
  if (!plainNavigation(event) || event.repeat) return;
  const target = event.target as HTMLElement | null;
  const stage = svg.value?.closest<HTMLElement>(".canvas-stage");
  // Only the active canvas owns these shortcuts. Controls and dialogs keep their
  // native Enter/Space actions; bubbling lets handled events reach us as handled.
  if (!target || !stage?.contains(target) || inputFocused(target)) return;
  const canvasTarget = target === stage || svg.value?.contains(target);
  if (event.key === "Escape" && fitting.value) { event.preventDefault(); event.stopImmediatePropagation(); stopFit(); return; }
  if (event.key === "Escape" && (props.drawing || mode !== "idle")) {
    event.preventDefault(); event.stopImmediatePropagation();
    if (props.drawing) cancel(); else cancelGesture();
  } else if (event.key === "Enter" && canvasTarget && props.drawing) {
    event.preventDefault(); event.stopImmediatePropagation(); finish();
  } else if (event.code === "Space" && canvasTarget) cancelGesture();
}

async function prepareEdges() {
  if (!props.imageUrl || url === props.imageUrl) return;
  const target = props.imageUrl;
  url = target;
  edgeMap.value = null;
  try {
    const image = new Image();
    image.decoding = "async";
    image.src = props.imageUrl;
    await image.decode();
    if (props.imageUrl !== target) return;
    const scale = Math.min(1, EDGE_MAP_MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) { url = ""; return; }
    context.drawImage(image, 0, 0, width, height);
    edgeMap.value = buildEdgeMap(context.getImageData(0, 0, width, height).data, width, height);
  } catch {
    // Allow a later attempt instead of sticking to "no snapping" forever.
    if (url === target) { url = ""; edgeMap.value = null; }
  }
}

function pointAt(event: PointerEvent): { x: number; y: number } {
  const rect = svg.value!.getBoundingClientRect();
  return { x: clamp01((event.clientX - rect.left) / rect.width), y: clamp01((event.clientY - rect.top) / rect.height) };
}

function snapped(point: { x: number; y: number }) {
  return edgeMap.value ? snapPoint(edgeMap.value, point, props.tolerance) : point;
}

function down(event: PointerEvent) {
  if (!props.drawing || props.panning) return;
  if (event.button !== 0 || pointerId !== null) return;
  event.preventDefault(); event.stopPropagation();
  capture(event);
  const rect = svg.value!.getBoundingClientRect();
  gestureScale = Math.max(1, Math.min(rect.width, rect.height));
  gestureMoved = 0;
  const raw = pointAt(event);
  if (draft.value.length >= 3) {
    const first = draft.value[0]!;
    if (atLassoStart(raw, first, rect, "click")) { finish(); return; }
  }
  const point = snapped(raw);
  mode = "draw";
  last = point;
  lastClient = { x: event.clientX, y: event.clientY };
  append(point, props.tolerance === 0);
}

function move(event: PointerEvent) {
  if (mode === "idle" || event.pointerId !== pointerId || props.panning) return;
  if (frameChanged()) { cancelGesture(); return; }
  event.preventDefault(); event.stopPropagation();
  const point = pointAt(event);
  if (mode === "draw") {
    // Measure travel in screen pixels against the short edge so the click/drag
    // decision matches the advertised 1.5% threshold on every aspect ratio.
    const stepPx = lastClient ? Math.hypot(event.clientX - lastClient.x, event.clientY - lastClient.y) : 0;
    lastClient = { x: event.clientX, y: event.clientY };
    if (stepPx < 1.2) return;
    gestureMoved += stepPx / gestureScale;
    last = point;
    append(snapped(point));
    if (draft.value.length > 8) {
      const first = draft.value[0]!;
      if (gestureFrame && atLassoStart(point, first, gestureFrame, "drag")) { finish(); return; }
    }
    return;
  }
  if (mode === "fit") {
    if (lastClient && Math.hypot(event.clientX - lastClient.x, event.clientY - lastClient.y) > 5) cancelGesture();
    return;
  }
  if (mode === "vertex" && vertexIndex >= 0) {
    const update = (ring: PolygonRing): PolygonRing => ring.map((p, i) => i === vertexIndex ? [point.x, point.y] : p);
    if (holeIndex >= 0) localHoles.value = localHoles.value.map((ring, i) => i === holeIndex ? update(ring) : ring);
    else local.value = update(local.value);
  } else if (mode === "move" && moveOrigin) {
    const moved = movePolygonMask(moveOrigin.mask, point.x - moveOrigin.point.x, point.y - moveOrigin.point.y);
    local.value = moved.points;
    localHoles.value = moved.version === 2 ? moved.holes : [];
  }
  last = point;
}

function append(point: { x: number; y: number }, exactClick = false) {
  const previous = draft.value[draft.value.length - 1];
  if (previous) {
    const distance = Math.hypot(previous[0] - point.x, previous[1] - point.y);
    if (distance === 0 || (!exactClick && distance < .002)) return;
  }
  draft.value = [...draft.value, [point.x, point.y]];
}

function up(event: PointerEvent) {
  if (mode === "idle" || event.pointerId !== pointerId) return;
  event.preventDefault(); event.stopPropagation();
  // ResizeObserver/prop updates may arrive after pointerup; recheck the actual frame.
  if (props.panning || frameChanged()) { cancelGesture(); return; }
  if (mode === "fit") {
    const index = vertexIndex;
    const click = lastClient && Math.hypot(event.clientX - lastClient.x, event.clientY - lastClient.y) <= 5;
    resetGesture();
    if (click) fitAt(index);
    return;
  }
  if (mode === "draw") {
    if (closesOnRelease(gestureMoved, props.autoClose)) finish();
    else if (draft.value.length >= 3) hint.value = "继续单击添加顶点；回到起点、按 Enter 或点“闭合选区”结束";
    else if (draft.value.length > 0) hint.value = "继续单击添加顶点，至少 3 个点后才能闭合";
  } else {
    if (!displayMask.value) { cancelGesture(); return; }
    if (props.mask && samePolygonContours(props.mask, displayMask.value)) { resetGesture(); return; }
    const problem = maskError(displayMask.value);
    if (problem) { cancelGesture(); hint.value = problem + " 本次调整未提交。"; return; }
    const points = copyPoints(local.value);
    const holes = displayMask.value.version === 2 ? localHoles.value.map(copyPoints) : undefined;
    resetGesture(); emit("update", points, holes); return;
  }
  resetGesture();
}

function finish() {
  if (draft.value.length < 3) { hint.value = "至少沿边缘拖动一圈再闭合"; return; }
  const points = props.tolerance === 0 && draft.value.length <= 256
    ? copyPoints(draft.value) : simplifyPath(draft.value, 256);
  if (points.length < 3) { hint.value = "选区太小，请重新圈选"; return; }
  if (props.mask) {
    const problem = maskError(withPolygonContours(props.mask, points));
    if (problem) { resetGesture(); hint.value = problem + " 已保留原选区，请调整外轮廓后重试。"; return; }
  }
  resetGesture();
  draft.value = [];
  emit("commit", points);
}

function cancel() { resetGesture(); draft.value = []; emit("cancel"); }

const canFinish = computed(() => props.drawing && draft.value.length >= 3);
function stopFit() {
  if (!fitting.value) return;
  if (mode === "fit") cancelGesture();
  fitting.value = false;
  hint.value = "";
}
function toggleFit() {
  if (fitting.value) { stopFit(); return; }
  if (!props.allowLocalFit || !editable.value || mode !== "idle" || props.panning) return;
  fitting.value = true;
  hint.value = "点一个外轮廓顶点，或聚焦后按 Enter。最多调整相邻三点，Esc 退出。";
}
function fitAt(index: number) {
  if (!fitting.value || !props.allowLocalFit || !editable.value || !props.mask || props.panning) return;
  if (!edgeMap.value || url !== props.imageUrl) {
    hint.value = "预览像素尚不可用，请稍后重试或退出贴边后手动拖动。";
    void prepareEdges(); return;
  }
  const result = fitLocalEdge(edgeMap.value, props.mask, index);
  if ("message" in result) { hint.value = result.message; return; }
  stopFit();
  emit("update", result.points);
}
defineExpose({ finish, cancel, canFinish, hint, fitting, toggleFit, stopFit });

function startVertex(index: number, event: PointerEvent, hole = -1) {
  if (event.button !== 0 || props.panning || pointerId !== null) return;
  event.preventDefault(); event.stopPropagation();
  capture(event);
  mode = fitting.value && hole < 0 ? "fit" : "vertex"; vertexIndex = index; holeIndex = hole; last = pointAt(event); lastClient = { x: event.clientX, y: event.clientY };
}
function startMove(event: PointerEvent) {
  if (event.button !== 0 || props.panning || pointerId !== null) return;
  event.preventDefault(); event.stopPropagation();
  capture(event);
  mode = "move"; last = pointAt(event); lastClient = { x: event.clientX, y: event.clientY };
  if (props.mask) moveOrigin = { mask: withPolygonContours(props.mask, local.value, localHoles.value), point: last };
}
</script>

<template>
  <div class="polygon-overlay" :class="{ drawing, fitting, 'show-overlay': showOverlay }">
    <svg ref="svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" :class="{ capturing: drawing && !panning, panning }"
      @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="cancelGesture" @lostpointercapture="cancelGesture">
      <path v-if="showOverlay && displayPoints.length > 2" :d="fillPath" class="polygon-fill" :class="{ inverted: mask?.inverted }" fill-rule="evenodd" />
      <polyline v-if="drawing && displayPoints.length > 1" :points="svgPoints" class="polygon-line open" />
      <path v-else-if="displayPoints.length > 2" :d="polygonRingPath(displayPoints)" class="polygon-line" />
      <path v-for="(ring, index) in displayHoles" :key="'hole-' + index" :d="polygonRingPath(ring)" class="polygon-line" :class="{ 'polygon-hole-selected': !drawing && selectedHole === index }" :data-hole="index" :data-selected="!drawing && selectedHole === index ? 'true' : undefined" />
      <template v-if="editable">
        <circle v-for="(point, index) in displayPoints" :key="index" :cx="point[0] * 1000" :cy="point[1] * 1000"
          r="6" :transform="handleTransform(point)" class="polygon-vertex" :data-vertex="index" @pointerdown="startVertex(index, $event)"
          :tabindex="panning ? -1 : 0" role="button" :aria-disabled="panning" :aria-label="handleLabel({ kind: 'vertex', index })"
          :aria-describedby="uid + '-keyboard-help'" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown"
          @focus="focusHandle({ kind: 'vertex', index })" @keydown="editKey($event, { kind: 'vertex', index })" />
        <template v-if="!fitting">
        <template v-for="(ring, hole) in displayHoles" :key="hole">
          <circle v-for="(point, index) in ring" :key="index" :cx="point[0] * 1000" :cy="point[1] * 1000"
            r="6" :transform="handleTransform(point)" class="polygon-vertex" :data-hole-vertex="hole + ':' + index" @pointerdown="startVertex(index, $event, hole)"
            :tabindex="panning ? -1 : 0" role="button" :aria-disabled="panning" :aria-label="handleLabel({ kind: 'vertex', index, hole })"
            :aria-describedby="uid + '-keyboard-help'" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown"
            @focus="focusHandle({ kind: 'vertex', index, hole })" @keydown="editKey($event, { kind: 'vertex', index, hole })" />
        </template>
        <circle v-if="displayPoints.length > 2" :cx="centroid[0] * 1000" :cy="centroid[1] * 1000" r="11" :transform="handleTransform(centroid)"
          class="polygon-move" data-testid="polygon-move" @pointerdown="startMove($event)"
          :tabindex="panning ? -1 : 0" role="button" :aria-disabled="panning" aria-label="整体移动选区"
          :aria-describedby="uid + '-keyboard-help'" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown"
          @focus="focusHandle({ kind: 'move' })" @keydown="editKey($event, { kind: 'move' })" />
        </template>
      </template>
    </svg>
    <span v-if="inspectedHoleCenter" class="polygon-hole-locator" data-testid="polygon-hole-locator" aria-hidden="true" :style="{ left: inspectedHoleCenter[0] * 100 + '%', top: inspectedHoleCenter[1] * 100 + '%' }"><small>{{ (selectedHole ?? 0) + 1 }}</small></span>
    <div v-if="!externalControls && drawing && draft.length > 2 && !autoClose" class="lasso-actions" @pointerdown.stop>
      <button type="button" class="primary" @click.stop="finish">闭合选区</button>
      <button type="button" @click.stop="cancel">取消</button>
    </div>
    <p v-if="editable" :id="uid + '-keyboard-help'" class="polygon-keyboard-help">{{ fitting ? '按 Enter 自动贴合此处外轮廓，最多调整相邻三点。Esc 退出。' : keyboardHelp }}</p>
    <p v-if="!externalControls" :hidden="!hint" class="lasso-hint" role="status" aria-live="polite" aria-atomic="true">{{ hint }}{{ drawing && tolerance > 0 && !edgeMap ? '；当前预览无法读取像素，已切换为普通套索（不吸附边缘）' : '' }}</p>
  </div>
</template>

<style scoped>
.polygon-overlay { position: absolute; inset: 0; pointer-events: none; }
.polygon-overlay svg { width: 100%; height: 100%; display: block; touch-action: none; }
.polygon-overlay svg.capturing { pointer-events: auto; cursor: crosshair; }
.polygon-overlay svg.panning { cursor: grab; }
.polygon-overlay svg.panning .polygon-vertex, .polygon-overlay svg.panning .polygon-move { pointer-events: none; }
.polygon-fill { fill: #ff9a4d; fill-opacity: .26; }
.polygon-fill.inverted { fill-opacity: .1; }
.polygon-line { fill: none; stroke: #fff; stroke-width: 1.6; stroke-dasharray: 7 5; vector-effect: non-scaling-stroke; filter: drop-shadow(0 0 1px rgba(0,0,0,.85)); }
.polygon-hole-selected { stroke: #ffb066; stroke-width: 3; stroke-dasharray: none; filter: drop-shadow(0 0 1px #000) drop-shadow(0 0 2px #000); }
.polygon-hole-locator { position: absolute; width: 24px; height: 24px; border: 1px dashed #ffb066; border-radius: 50%; transform: translate(-50%, -50%); box-shadow: 0 0 0 1px #0009; pointer-events: none; }
.polygon-hole-locator small { position: absolute; right: -9px; top: -8px; min-width: 14px; height: 14px; padding: 0 2px; border-radius: 3px; color: #181818; background: #ffb066; font: 10px/14px sans-serif; text-align: center; }
.polygon-line.open { stroke-dasharray: 4 4; }
.polygon-vertex { fill: #fff; stroke: #1c1c1c; stroke-width: 1.5; vector-effect: non-scaling-stroke; pointer-events: auto; cursor: grab; }
.fitting .polygon-vertex { fill: #ffb066; cursor: crosshair; }
.fitting .polygon-vertex:hover { fill: white; stroke: #ff9a4d; }
.polygon-vertex:hover { fill: #ffb066; }
.polygon-vertex:focus-visible, .polygon-move:focus-visible { outline: none; fill: #ffb066; stroke: #fff; stroke-width: 1.5; filter: drop-shadow(0 0 2px #000) drop-shadow(0 0 3px #ff9a4d); }
.polygon-keyboard-help { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.polygon-move { fill: rgba(255,154,77,.9); stroke: #fff; stroke-width: 1.5; vector-effect: non-scaling-stroke; pointer-events: auto; cursor: move; }
.lasso-actions { position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%); display: flex; gap: 8px; pointer-events: auto; }
.lasso-actions button { border: 1px solid rgba(255,255,255,.28); background: rgba(24,24,24,.92); color: #f2f2f2; padding: 6px 12px; border-radius: 6px; font-size: 12px; cursor: pointer; }
.lasso-actions button.primary { background: #ff9a4d; border-color: #ff9a4d; color: #241200; font-weight: 600; }
.lasso-hint { position: absolute; left: 10px; top: 10px; margin: 0; padding: 4px 8px; border-radius: 4px; background: rgba(18,18,18,.86); color: #f3f3f3; font-size: 11px; line-height: 16px; max-width: 70%; }
</style>
