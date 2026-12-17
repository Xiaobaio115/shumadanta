<script setup lang="ts">
import { computed } from "vue";
import type { Overlay } from "../api/types";
import { overlayBox } from "../domain/overlay-transform";
const props = defineProps<{ layer: Overlay; width: number; height: number; pending: boolean }>();
const style = computed(() => {
  const box = overlayBox(props.layer, props);
  return { left: box.x + "px", top: box.y + "px", width: box.width + "px", height: box.height + "px", transform: "translate(-50%, -50%) rotate(" + props.layer.rotation + "deg)" };
});
</script>
<template>
  <div class="overlay-transform-box" :class="{ 'is-pending': pending }" :style="style" data-testid="overlay-transform-box" aria-label="所选图层内容框">
    <button class="overlay-handle overlay-move" data-overlay-handle="move" data-testid="overlay-move-handle" aria-label="移动图层" title="拖动移动图层"><span>＋</span></button>
    <button class="overlay-handle overlay-scale" data-overlay-handle="scale-se" data-testid="overlay-scale-se" aria-label="等比缩放图层" title="拖动等比缩放"><span></span></button>
    <i class="overlay-rotate-stem" aria-hidden="true"></i>
    <button class="overlay-handle overlay-rotate" data-overlay-handle="rotate" data-testid="overlay-rotate-handle" aria-label="旋转图层" title="拖动旋转"><span></span></button>
  </div>
</template>
