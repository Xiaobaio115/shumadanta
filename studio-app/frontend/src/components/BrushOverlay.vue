<script setup lang="ts">
import { rasterBounds } from "../domain/mask-focus";
import { ref, watch, onBeforeUnmount, onMounted } from "vue";
import type { BrushMask, BrushStroke } from "../api/types";
import { applyStroke, brushWeights } from "../domain/brush";
import { writeAlphaInspection } from "../domain/alpha-inspection";
import type { AlphaInspection } from "../stores/canvas-view";
const props = withDefaults(defineProps<{ mask: BrushMask; pending?: BrushStroke | null; showOverlay?: boolean; thumbnail?: boolean; aspect?: number; source?: HTMLImageElement; inspection?: AlphaInspection }>(), { showOverlay: true, thumbnail: false, aspect: 1 });
const unavailable = ref(false);
let guide: { image: HTMLImageElement; url: string; width: number; height: number; pixels: Uint8ClampedArray } | undefined;
function sourcePixels(image: HTMLImageElement, width: number, height: number) {
  const url = image.currentSrc || image.src;
  if (guide && guide.image === image && guide.url === url && guide.width === width && guide.height === height) return guide.pixels;
  const copy = document.createElement("canvas");
  copy.width = width; copy.height = height;
  const context = copy.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");
  context.drawImage(image, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  guide = { image, url, width, height, pixels };
  return pixels;
}
const canvas = ref<HTMLCanvasElement>();
let frame = 0, observer: ResizeObserver | undefined, cacheKey = "";
let cached: Float32Array = new Float32Array(0);
function focusBounds() {
  // A hidden overlay or a just-edited layer can still have a paint queued.
  if (frame) { cancelAnimationFrame(frame); paint(); }
  const el = canvas.value;
  return el && props.showOverlay
    ? rasterBounds(cached, el.width, el.height) : null;
}
defineExpose({ focusBounds });
function paint() {
  frame = 0;
  const el = canvas.value; if (!el) return;
  unavailable.value = false;
  const rect = el.getBoundingClientRect();
  const limit = props.thumbnail ? 64 : 900;
  const scale = Math.min(1, limit / Math.max(rect.width, rect.height));
  const width = Math.max(1, Math.round(rect.width * scale)), height = Math.max(1, Math.round(rect.height * scale));
  const key = JSON.stringify([props.mask, width, height, props.aspect]);
  if (key !== cacheKey) {
    cached = brushWeights({ ...props.mask, inverted: false }, width, height, props.aspect);
    cacheKey = key;
  }
  const weights = cached.slice();
  if (props.pending) applyStroke(weights, props.pending, width, height, props.aspect);
  el.width = width; el.height = height;
  const context = el.getContext("2d"); if (!context || !props.showOverlay) return;
  const image = context.createImageData(width, height);
  if (!props.thumbnail && props.inspection && props.inspection !== "overlay") {
    const source = props.source;
    if (!source?.complete || !source.naturalWidth || !source.naturalHeight) return;
    try {
      writeAlphaInspection(image.data, sourcePixels(source, width, height), weights, props.mask.inverted, props.inspection);
      context.putImageData(image, 0, 0);
      return;
    } catch {
      unavailable.value = true;
    }
  }
  for (let i = 0; i < weights.length; i++) {
    const w = props.mask.inverted ? 1 - weights[i]! : weights[i]!;
    image.data[i * 4] = 255; image.data[i * 4 + 1] = 167; image.data[i * 4 + 2] = 79;
    image.data[i * 4 + 3] = Math.round(w * 112);
  }
  context.putImageData(image, 0, 0);
}
function schedule() { if (!frame) frame = requestAnimationFrame(paint); }
watch(() => props.source, (source, _, cleanup) => {
  guide = undefined;
  source?.addEventListener("load", schedule);
  cleanup(() => source?.removeEventListener("load", schedule));
  schedule();
}, { immediate: true });
watch(() => [props.inspection, props.mask, props.pending, props.showOverlay, props.aspect], schedule, { deep: true, flush: "post" });
onMounted(() => { observer = new ResizeObserver(schedule); if (canvas.value) observer.observe(canvas.value); schedule(); });
onBeforeUnmount(() => { observer?.disconnect(); cancelAnimationFrame(frame); });
</script>
<template><canvas ref="canvas" class="brush-overlay" data-testid="brush-overlay" aria-hidden="true" /><span v-if="unavailable" class="comparison-label" role="status">无法读取原图，已切回橙色叠加</span></template>
