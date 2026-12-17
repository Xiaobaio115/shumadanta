<script setup lang="ts">
import { computed } from "vue";
import type { ManualControlPoint } from "../api/types";
import { pointPixels } from "../domain/reshape";
const props = defineProps<{ points: ManualControlPoint[]; selectedId: string; pending: ManualControlPoint | null; size: { width: number; height: number } }>();
const visible = computed(() => {
  const points = props.points.map(p => p.id === props.pending?.id ? props.pending : p);
  if (props.pending && !props.points.some(p => p.id === props.pending?.id)) points.push(props.pending);
  return points.map(point => ({ point, ...pointPixels(point, props.size) }));
});
</script>
<template>
  <svg class="reshape-overlay" data-testid="reshape-overlay" aria-label="液化控制点、推移箭头与范围" :viewBox="'0 0 ' + Math.max(1, size.width - 1) + ' ' + Math.max(1, size.height - 1)" preserveAspectRatio="none">
    <g v-for="(item, i) in visible" :key="item.point.id" :class="{ selected: item.point.id === selectedId || item.point.id === pending?.id, disabled: !item.point.enabled }" :data-reshape-id="item.point.id">
      <circle data-testid="reshape-radius" class="reshape-radius" :cx="item.centerX" :cy="item.centerY" :r="item.radius" />
      <line class="reshape-arrow-shadow" :x1="item.x" :y1="item.y" :x2="item.endX" :y2="item.endY" />
      <line class="reshape-arrow" :x1="item.x" :y1="item.y" :x2="item.endX" :y2="item.endY" />
      <circle data-testid="reshape-start" data-reshape-handle="start" class="reshape-start" :cx="item.x" :cy="item.y" :r="Math.min(size.width, size.height) * .014"><title>{{ '液化点 ' + (i + 1) + ' 起点' }}</title></circle><text class="reshape-number" :x="item.x" :y="item.y" :font-size="Math.min(size.width, size.height) * .022">{{ i + 1 }}</text>
      <circle data-testid="reshape-end" data-reshape-handle="end" class="reshape-end" :cx="item.endX" :cy="item.endY" :r="Math.min(size.width, size.height) * .018"><title>{{ '液化点 ' + (i + 1) + ' 终点，拖动调整推移' }}</title></circle>
      <path class="reshape-arrow-head" :transform="'translate(' + item.endX + ' ' + item.endY + ') rotate(' + Math.atan2(item.endY - item.y, item.endX - item.x) * 180 / Math.PI + ')'" :d="'M ' + (-size.width * .012) + ' ' + (-size.width * .008) + ' L 0 0 L ' + (-size.width * .012) + ' ' + (size.width * .008)" />
    </g>
  </svg>
</template>
