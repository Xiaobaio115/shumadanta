<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ObjectHintStroke, type HintPoint } from "../domain/object-hint-stroke";
import type { ObjectSelectionHint } from "../api/types";
import { plainNavigation } from "../domain/keyboard-navigation";
const props = defineProps<{
  hints: ObjectSelectionHint[];
  strokeEnabled: boolean;
  radius: number;
  kind: ObjectSelectionHint["kind"] | null;
  active: boolean;
  editable: boolean;
  selected: number;
  panning: boolean;
  width: number;
  height: number;
  revision: string;
}>();
const emit = defineEmits<{
  stroke: [points: HintPoint[]]; reject: [message: string];
  add: [x: number, y: number]; focusCanvas: []; select: [index: number];
  move: [index: number, point: { x: number; y: number }]; remove: [index: number];
}>();
const root = ref<HTMLElement>(), svg = ref<SVGSVGElement>();
const shortEdge = computed(() => Math.min(props.width, props.height));
type Gesture = { id: number; x: number; y: number; rect: DOMRect; revision: string; index: number; target: Element; start?: ObjectSelectionHint };
let pressed: Gesture | null = null;
let stroke: ObjectHintStroke | null = null;
const strokePoints = ref<HintPoint[]>([]), strokeProblem = ref(false);
const preview = ref<{ index: number; x: number; y: number } | null>(null);
const displayed = computed(() => props.hints.map((hint, index) => preview.value?.index === index ? { ...hint, x: preview.value.x, y: preview.value.y } : hint));
function cancel() {
  const gesture = pressed; pressed = null; preview.value = null;
  stroke = null; strokePoints.value = []; strokeProblem.value = false;
  if (gesture?.target.hasPointerCapture(gesture.id)) gesture.target.releasePointerCapture(gesture.id);
}
function down(e: PointerEvent, index = -1) {
  if (props.panning || (index < 0 ? !props.active : !props.editable) || e.button !== 0 || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
  e.stopPropagation(); e.preventDefault(); cancel();
  const rect = svg.value?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return;
  const target = e.currentTarget as Element;
  if (index < 0) emit("focusCanvas");
  else { emit("select", index); (target as HTMLElement).focus({ preventScroll: true }); }
  pressed = { id: e.pointerId, x: e.clientX, y: e.clientY, rect, revision: props.revision, index, target,
    start: index < 0 ? undefined : { ...props.hints[index] } };
  if (index < 0 && props.strokeEnabled) {
    stroke = new ObjectHintStroke({ x: (e.clientX-rect.left)/rect.width, y: (e.clientY-rect.top)/rect.height },
      props.width, props.height, props.radius, 32-props.hints.length);
    strokePoints.value = [...stroke.points]; strokeProblem.value = !!stroke.problem;
  }
  target.setPointerCapture(e.pointerId);
}
function valid(start: Gesture) {
  const rect = svg.value?.getBoundingClientRect();
  return !props.panning && (start.index < 0 ? props.active : props.editable) && props.revision === start.revision && !!rect &&
    rect.x === start.rect.x && rect.y === start.rect.y && rect.width === start.rect.width && rect.height === start.rect.height;
}
function position(e: PointerEvent, start: Gesture) {
  const clamp = (n: number) => Math.max(0, Math.min(1, n));
  return { x: clamp(start.start!.x + (e.clientX - start.x) / start.rect.width),
    y: clamp(start.start!.y + (e.clientY - start.y) / start.rect.height) };
}
function move(e: PointerEvent) {
  const start = pressed;
  if (!start || start.id !== e.pointerId) return;
  e.stopPropagation();
  if (!valid(start)) { cancel(); return; }
  if (start.index < 0) {
    if (stroke) {
      stroke.extend({ x: (e.clientX-start.rect.left)/start.rect.width, y: (e.clientY-start.rect.top)/start.rect.height });
      strokePoints.value = [...stroke.points]; strokeProblem.value = !!stroke.problem;
    }
    return;
  }
  preview.value = { index: start.index, ...position(e, start) };
}
function up(e: PointerEvent) {
  const start = pressed;
  if (!start || start.id !== e.pointerId) return;
  e.stopPropagation(); const accepted = valid(start), drawn = stroke; cancel();
  if (!accepted) return;
  if (start.index >= 0) {
    if (e.clientX !== start.x || e.clientY !== start.y) emit("move", start.index, position(e, start));
    return;
  }
  if (drawn) {
    const points = drawn.finish({ x: (e.clientX-start.rect.left)/start.rect.width, y: (e.clientY-start.rect.top)/start.rect.height });
    if (drawn.problem) emit("reject", drawn.problem === "outside" ? "笔划移出了照片，本笔未添加。" :
      "最多添加32个提示，本笔未添加。请缩短笔划、增大标记半径或移除多余标记。");
    else emit("stroke", points);
    return;
  }
  if (Math.hypot(e.clientX-start.x,e.clientY-start.y)>5) return;
  const x=(e.clientX-start.rect.left)/start.rect.width, y=(e.clientY-start.rect.top)/start.rect.height;
  if (x>=0 && x<=1 && y>=0 && y<=1) emit("add", x, y);
}
async function key(e: KeyboardEvent, index: number) {
  if (!plainNavigation(e) || !props.editable || props.panning) return;
  if (e.key === "Escape") {
    e.preventDefault(); e.stopPropagation();
    if (pressed) cancel();
    else { emit("select", -1); emit("focusCanvas"); }
    return;
  }
  if (pressed) return;
  if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault(); e.stopPropagation(); emit("remove", index);
    await nextTick();
    const button = root.value?.querySelector<HTMLButtonElement>(`[data-hint-handle="${Math.min(index, props.hints.length - 1)}"]`);
    if (button) button.focus({ preventScroll: true }); else emit("focusCanvas");
    return;
  }
  const delta = ({ ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] } as Record<string, number[]>)[e.key];
  if (!delta) return;
  e.preventDefault(); e.stopPropagation();
  const hint = props.hints[index], step = e.shiftKey ? 10 : 1;
  emit("move", index, { x: Math.max(0, Math.min(1, hint.x + delta[0]*step/Math.max(1, props.width-1))),
    y: Math.max(0, Math.min(1, hint.y + delta[1]*step/Math.max(1, props.height-1))) });
}
watch(() => [props.revision, props.active, props.editable, props.panning, props.width, props.height, props.strokeEnabled, props.radius, props.kind], cancel, {flush:"sync"});
watch(() => props.hints, cancel, { deep: true, flush: "sync" });
onMounted(() => window.addEventListener("blur", cancel));
onBeforeUnmount(() => { window.removeEventListener("blur", cancel); cancel(); });
</script>

<template>
  <div ref="root" class="object-hint-overlay" :class="{ active: active && !panning }" data-testid="object-hint-overlay">
    <svg ref="svg" :viewBox="`0 0 ${width} ${height}`" preserveAspectRatio="none" aria-hidden="true" @pointerdown="down($event)" @pointermove="move" @pointerup="up" @pointercancel="cancel" @lostpointercapture="cancel">
      <circle v-for="(hint,index) in displayed" :key="index" :cx="hint.x * width" :cy="hint.y * height" :r="hint.radius * shortEdge" :class="[hint.kind, { selected: selected === index }]" :data-hint-index="index" />
      <circle v-for="(point,index) in strokePoints" :key="`pending-${index}`" data-testid="object-hint-stroke-preview"
        :cx="point.x * width" :cy="point.y * height" :r="radius * shortEdge"
        :class="[kind, 'pending', { invalid: strokeProblem }]" />
    </svg>
    <span v-if="strokePoints.length" class="stroke-status" role="status">{{ strokeProblem ? '本笔无法添加，请缩短笔划或留在照片内' : `松开添加 ${strokePoints.length} 个提示 · Esc 取消` }}</span>
    <button v-for="(hint,index) in displayed" :key="index" type="button" class="hint-symbol" :class="hint.kind"
      :data-hint-handle="index" :disabled="!editable || panning" :aria-pressed="selected === index"
      :style="{left:hint.x*100+'%', top:hint.y*100+'%'}"
      :aria-label="`${hint.kind === 'foreground' ? '保留' : '排除'}提示 ${index+1}，方向键移动，Delete删除`"
      @pointerdown.stop="down($event,index)" @pointermove="move" @pointerup="up" @pointercancel="cancel" @lostpointercapture="cancel"
      @click.stop="emit('select',index)" @keydown="key($event,index)">
      <span aria-hidden="true">{{ hint.kind === 'foreground' ? '+' : '−' }}</span>
    </button>
  </div>
</template>

<style scoped>
.object-hint-overlay { position:absolute; inset:0; pointer-events:none; }
svg { display:block; width:100%; height:100%; touch-action:none; }
.active svg { pointer-events:auto; cursor:crosshair; }
circle { stroke-width:1.5; vector-effect:non-scaling-stroke; }
circle.foreground { fill:#49d5b838; stroke:#72f1d4; }
circle.background { fill:#fc878b38; stroke:#ff9ca0; stroke-dasharray:3 2; }
circle.selected { stroke-width:2.5; }
circle.pending { stroke-dasharray:2 2; }
circle.invalid { fill:#f45b5b30; stroke:#ff7777; }
.stroke-status { position:absolute; bottom:10px; left:50%; transform:translateX(-50%); max-width:calc(100% - 20px); padding:5px 9px; color:#fff; background:#181818e8; border-radius:4px; font-size:12px; text-align:center; }
.hint-symbol { position:absolute; transform:translate(-50%,-50%); width:22px; height:22px; min-width:0; min-height:0; padding:0; border:1px solid currentColor; border-radius:50%; background:#181818ed; color:#72f1d4; text-align:center; font:600 15px/20px system-ui; box-shadow:0 0 2px #000; pointer-events:auto; cursor:move; touch-action:none; }
.active .hint-symbol { pointer-events:none; }
.hint-symbol.background { color:#ff9ca0; }
.hint-symbol:focus-visible { outline:2px solid #fff; outline-offset:3px; }
.hint-symbol[aria-pressed="true"] { box-shadow:0 0 0 2px #181818, 0 0 0 3px currentColor; }
.hint-symbol:disabled { pointer-events:none; cursor:default; }
</style>
