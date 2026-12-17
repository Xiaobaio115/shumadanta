<script setup lang="ts">
import { computed } from "vue";
import { featureLabels } from "../domain/face-protection";
import type { MaskHandle } from "../domain/masks";
import type { ManualMask } from "../api/types";
const props = withDefaults(defineProps<{
  mask: ManualMask;
  thumbnail?: boolean;
  showOverlay?: boolean;
  drawing?: boolean;
}>(), { thumbnail: false, showOverlay: true, drawing: false });
const emit = defineEmits<{ nudge: [handle: MaskHandle, dx: number, dy: number] }>();
const handles = computed(() => {
  const m = props.mask, cx = (m.x1 + m.x2) / 2, cy = (m.y1 + m.y2) / 2;
  const list: { id: MaskHandle; x: number; y: number; label: string }[] = m.kind !== "LINEAR" ? [
    { id: "nw", x: m.x1, y: m.y1, label: "左上缩放" },
    { id: "n", x: cx, y: m.y1, label: "上边缩放" },
    { id: "ne", x: m.x2, y: m.y1, label: "右上缩放" },
    { id: "e", x: m.x2, y: cy, label: "右边缩放" },
    { id: "se", x: m.x2, y: m.y2, label: "右下缩放" },
    { id: "s", x: cx, y: m.y2, label: "下边缩放" },
    { id: "sw", x: m.x1, y: m.y2, label: "左下缩放" },
    { id: "w", x: m.x1, y: cy, label: "左边缩放" },
  ] : [
    { id: "start", x: m.x1, y: m.y1, label: "渐变起点" },
    { id: "end", x: m.x2, y: m.y2, label: "渐变终点" },
  ];
  list.push({ id: "move", x: cx, y: cy, label: "移动蒙版" });
  if (m.kind === "PROTECTED_RADIAL") for (const f of m.features) {
    if (f.enabled) list.push({ id: `feature-${f.id}`, x: m.x1 + f.x * (m.x2 - m.x1),
      y: m.y1 + f.y * (m.y2 - m.y1), label: `移动${featureLabels[f.id]}保护点` });
  }
  return list;
});
function keydown(event: KeyboardEvent, handle: MaskHandle) {
  const directions: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
  };
  const direction = directions[event.key];
  if (!direction) return;
  event.preventDefault();
  event.stopPropagation();
  const step = event.shiftKey ? .01 : .001;
  emit("nudge", handle, direction[0] * step, direction[1] * step);
}
const protectedMask = computed(() => props.mask.kind === "PROTECTED_RADIAL" ? props.mask : null);
const frameTransform = computed(() => `translate(${props.mask.x1 * 1000} ${props.mask.y1 * 1000}) scale(${(props.mask.x2 - props.mask.x1) * 1000} ${(props.mask.y2 - props.mask.y1) * 1000})`);
const uid = `overlay-${crypto.randomUUID()}`;
const first = computed(() => (props.mask.inverted ? "black" : "white"));
const last = computed(() => (props.mask.inverted ? "white" : "black"));
const ellipse = computed(() => ({
  cx: (props.mask.x1 + props.mask.x2) * 500,
  cy: (props.mask.y1 + props.mask.y2) * 500,
  rx: (props.mask.x2 - props.mask.x1) * 500,
  ry: (props.mask.y2 - props.mask.y1) * 500,
}));
</script>
<template>
  <div class="mask-overlay" :class="{ 'mask-drawing': drawing, 'mask-miniature': thumbnail }"
    :role="thumbnail ? undefined : 'group'" :aria-label="thumbnail ? undefined : '蒙版影响区域'">
  <svg
    class="mask-shape"
    viewBox="0 0 1000 1000"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    <defs>
      <template v-if="protectedMask">
        <radialGradient :id="`${uid}-base-gradient`">
          <stop :offset="1 - mask.feather" stop-color="white" />
          <stop offset="1" stop-color="black" />
        </radialGradient>
        <mask :id="`${uid}-base`" maskUnits="userSpaceOnUse" x="0" y="0" width="1000" height="1000">
          <rect width="1000" height="1000" fill="black" />
          <ellipse v-bind="ellipse" :fill="mask.feather === 0 ? 'white' : `url(#${uid}-base-gradient)`" />
        </mask>
        <radialGradient :id="`${uid}-hole-gradient`">
          <stop offset=".65" stop-color="black" :stop-opacity="protectedMask.protection" />
          <stop offset="1" stop-color="black" stop-opacity="0" />
        </radialGradient>
        <mask v-for="f in protectedMask.features" :key="f.id" :id="`${uid}-${f.id}`" maskUnits="userSpaceOnUse" x="0" y="0" width="1000" height="1000">
          <rect width="1000" height="1000" fill="white" />
          <g v-if="f.enabled" :transform="frameTransform"><ellipse :cx="f.x" :cy="f.y" :rx="f.rx" :ry="f.ry" :transform="`rotate(${f.angle} ${f.x} ${f.y})`" :fill="`url(#${uid}-hole-gradient)`" /></g>
        </mask>
      </template>
      <radialGradient :id="`${uid}-radial`">
        <stop :offset="1 - mask.feather" :stop-color="first" />
        <stop offset="1" :stop-color="last" />
      </radialGradient>
      <linearGradient
        :id="`${uid}-linear`"
        gradientUnits="userSpaceOnUse"
        :x1="mask.x1 * 1000"
        :y1="mask.y1 * 1000"
        :x2="mask.x2 * 1000"
        :y2="mask.y2 * 1000"
      >
        <stop :offset="(1 - mask.feather) / 2" :stop-color="first" />
        <stop :offset="(1 + mask.feather) / 2" :stop-color="last" />
      </linearGradient>
      <mask
        :id="uid"
        maskUnits="userSpaceOnUse"
        x="0"
        y="0"
        width="1000"
        height="1000"
      >
        <template v-if="protectedMask">
          <rect width="1000" height="1000" :fill="mask.inverted ? 'white' : 'black'" />
          <g :mask="`url(#${uid}-eye-1)`"><g :mask="`url(#${uid}-eye-2)`"><g :mask="`url(#${uid}-mouth)`">
            <rect width="1000" height="1000" :fill="mask.inverted ? 'black' : 'white'" :mask="`url(#${uid}-base)`" />
          </g></g></g>
        </template>
        <template v-else-if="mask.kind !== 'LINEAR'">
          <rect width="1000" height="1000" :fill="last" />
          <ellipse v-bind="ellipse" :fill="`url(#${uid}-radial)`" />
        </template>
        <rect v-else width="1000" height="1000" :fill="`url(#${uid}-linear)`" />
      </mask>
    </defs>
    <rect
      v-if="showOverlay"
      width="1000"
      height="1000"
      fill="#ffa74f"
      opacity=".4"
      :mask="`url(#${uid})`"
    />
    <g fill="none" stroke="white" stroke-width="1.5">
      <template v-if="mask.kind !== 'LINEAR'">
        <rect v-if="!thumbnail" :x="mask.x1 * 1000" :y="mask.y1 * 1000"
          :width="(mask.x2 - mask.x1) * 1000" :height="(mask.y2 - mask.y1) * 1000"
          stroke-dasharray="3 4" stroke-opacity=".6" vector-effect="non-scaling-stroke" />
        <ellipse v-bind="ellipse" vector-effect="non-scaling-stroke" />
        <ellipse
          :cx="ellipse.cx"
          :cy="ellipse.cy"
          :rx="ellipse.rx * (1 - mask.feather)"
          :ry="ellipse.ry * (1 - mask.feather)"
          stroke-dasharray="5 4"
          vector-effect="non-scaling-stroke"
        />
      </template>
      <template v-else>
        <line
          :x1="mask.x1 * 1000"
          :y1="mask.y1 * 1000"
          :x2="mask.x2 * 1000"
          :y2="mask.y2 * 1000"
          vector-effect="non-scaling-stroke"
        />
        <circle :cx="mask.x1 * 1000" :cy="mask.y1 * 1000" r="8" fill="white" />
        <circle :cx="mask.x2 * 1000" :cy="mask.y2 * 1000" r="8" />
      </template>
    </g>
    <g v-if="protectedMask" :transform="frameTransform" fill="none" stroke="white" stroke-width="1.5" stroke-dasharray="3 3" data-testid="protected-feature-outlines">
      <ellipse v-for="f in protectedMask.features.filter(f => f.enabled)" :key="f.id" :data-feature-id="f.id" :cx="f.x" :cy="f.y" :rx="f.rx" :ry="f.ry" :transform="`rotate(${f.angle} ${f.x} ${f.y})`" vector-effect="non-scaling-stroke" />
    </g>
    <g v-if="!thumbnail && !drawing" class="mask-move-target" data-mask-handle="move">
      <ellipse v-if="mask.kind !== 'LINEAR'" v-bind="ellipse" fill="transparent" />
      <line v-else :x1="mask.x1 * 1000" :y1="mask.y1 * 1000" :x2="mask.x2 * 1000" :y2="mask.y2 * 1000"
        stroke="transparent" stroke-width="20" vector-effect="non-scaling-stroke" />
    </g>
  </svg>
  <template v-if="!thumbnail && !drawing">
    <button v-for="handle in handles" :key="handle.id" type="button"
      class="mask-handle" :class="`mask-handle-${handle.id}`"
      :style="{ left: `${handle.x * 100}%`, top: `${handle.y * 100}%` }"
      :data-mask-handle="handle.id" :aria-label="handle.label"
      :title="`${handle.label} · 拖动或方向键微调，Shift 加速`"
      @keydown="keydown($event, handle.id)">
      <span aria-hidden="true">{{ handle.id === 'move' ? '✥' : handle.id.startsWith('feature-') ? '+' : '' }}</span>
    </button>
  </template>
  </div>
</template>
