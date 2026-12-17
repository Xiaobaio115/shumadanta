<script setup lang="ts">
import { rasterBounds } from "../domain/mask-focus";
import { computed, ref, shallowRef, watch, onMounted, onBeforeUnmount } from "vue";
import type { AlphaMask, BrushStroke, Recipe } from "../api/types";
import { api, artifactUrl } from "../api/client";
import type { AlphaInspection } from "../stores/canvas-view";
import { alphaGuideRecipe } from "../domain/alpha-refine";
import { recipeHash } from "../domain/recipe";
import { translatedAlpha, transformedAlpha, alphaStroke } from "../domain/alpha-transform";
import { applyStroke } from "../domain/brush";
import { writeAlphaInspection, sampleAlpha, inspectRegion, type ProbeBox, type AlphaGrid } from "../domain/alpha-inspection";
const props = defineProps<{ mask: AlphaMask; baseMask: AlphaMask; photoId: string; version: number; basisId: string;
  recipe: Recipe; sourceUrl: string; pending?: BrushStroke | null; showOverlay: boolean; aspect: number; inspection?: AlphaInspection; sourceWidth?: number; sourceHeight?: number; fine?: boolean; viewKey?: string }>();
const emit = defineEmits<{ ready: [value: boolean] }>();
const canvas = ref<HTMLCanvasElement>(), loading = ref(true), error = ref(""), retry = ref(0);
const sourceHasTransparency = ref(false);
const fineCanvas = ref<HTMLCanvasElement>(), fineVisible = ref(false);
// An opaque source permits an immutable, unclipped seed for every mask version.
// With source transparency, the guide has already lost hidden model alpha: ask
// the worker to transform the model first, then recover it at the destination.
const guide = computed(() => {
  const recipe = alphaGuideRecipe(props.recipe, { ...props.baseMask, version: 1 });
  if (sourceHasTransparency.value && props.mask.version >= 3) {
    recipe.localAdjustments[0]!.mask = { ...props.mask, classes: [...props.mask.classes], inverted: false, strokes: [] };
  }
  return recipe;
});
const sourceIdentity = computed(() => JSON.stringify([props.photoId, props.version, props.basisId,
  alphaGuideRecipe(props.recipe, { ...props.baseMask, version: 1 }), props.sourceUrl, retry.value]));
const identity = computed(() => JSON.stringify([sourceIdentity.value, guide.value]));
let model: HTMLImageElement | undefined, source: HTMLImageElement | undefined;
let frame = 0, observer: ResizeObserver | undefined, cacheKey = "";
let seed = new Float32Array(0), sourcePixels: Uint8ClampedArray = new Uint8ClampedArray(0), committed: Float32Array = new Float32Array(0);
let committedKey = "", readyIdentity = "";
let fineSeedModel: HTMLImageElement | undefined, fineSeed = new Float32Array(0);
const painted = shallowRef<AlphaGrid | null>(null);
function focusBounds() {
  // A hidden overlay or a just-edited layer can still have a paint queued.
  if (frame) { cancelAnimationFrame(frame); paint(); }
  const el = canvas.value;
  return el && props.showOverlay && !loading.value && !error.value && painted.value
    ? rasterBounds(committed, el.width, el.height, sourcePixels) : null;
}
defineExpose({ focusBounds, region(box: ProbeBox) {
  return !props.showOverlay || loading.value || error.value ? null : inspectRegion(painted.value, box);
}, coverageAt(x: number, y: number) {
  return !props.showOverlay || loading.value || error.value ? null : sampleAlpha(painted.value, x, y);
} });
function schedule() { if (!frame) frame = requestAnimationFrame(paint); }
function paint() {
  frame = 0;
  painted.value = null;
  fineVisible.value = false;
  const el = canvas.value; if (!el) return;
  const rect = el.getBoundingClientRect(), scale = Math.min(1, 1200 / Math.max(1, rect.width, rect.height));
  const width = Math.max(1, Math.round(rect.width * scale)), height = Math.max(1, Math.round(rect.height * scale));
  el.width = width; el.height = height;
  const context = el.getContext("2d", { willReadFrequently: true });
  if (!context || !model || !source || !props.showOverlay) return;
  const key = JSON.stringify([identity.value, width, height]);
  if (cacheKey !== key) {
    context.drawImage(source, 0, 0, width, height);
    const original = context.getImageData(0, 0, width, height).data;
    context.clearRect(0, 0, width, height);
    const transparent = original.some((value, index) => index % 4 === 3 && value < 255);
    if (sourceHasTransparency.value !== transparent) {
      sourceHasTransparency.value = transparent;
      // Changing guide coordinates invalidates the pending image synchronously.
      if (!model || !source) return;
    }
    context.drawImage(model, 0, 0, width, height);
    const data = context.getImageData(0, 0, width, height).data;
    seed = new Float32Array(width * height); sourcePixels = original;
    for (let i = 0; i < seed.length; i++) {
      // The transparent guide includes source alpha. Recover the seed where visible,
      // then reapply source alpha after strokes/inversion so invisible RGB stays invisible.
      seed[i] = original[i * 4 + 3]! > 0 ? Math.min(1, data[i * 4 + 3]! / original[i * 4 + 3]!) : 0;
    }
    cacheKey = key;
  }
  // Keep committed strokes cached; pointer movement only rasterizes the pending stroke.
  const nextCommittedKey = JSON.stringify([key, props.mask.strokes, props.mask.offsetX, props.mask.offsetY, props.mask.scale, props.mask.rotation, props.aspect]);
  if (committedKey !== nextCommittedKey) {
    committed = sourceHasTransparency.value ? seed.slice() : props.mask.version === 4 ? transformedAlpha(seed, width, height, props.mask, props.aspect) : translatedAlpha(seed, width, height, props.mask.offsetX ?? 0, props.mask.offsetY ?? 0);
    for (const stroke of props.mask.strokes ?? []) applyStroke(committed, alphaStroke(props.mask, stroke, 1, props.aspect), width, height, props.aspect);
    committedKey = nextCommittedKey;
  }
  const weights = committed.slice();
  if (props.pending) applyStroke(weights, props.pending, width, height, props.aspect);
  const image = context.createImageData(width, height);
  writeAlphaInspection(image.data, sourcePixels, weights, props.mask.inverted, props.inspection ?? "overlay");
  context.clearRect(0, 0, width, height); context.putImageData(image, 0, 0);
  painted.value = { source: sourcePixels, weights, width, height, inverted: props.mask.inverted };
  paintFine();
}
// At 100% and above, sample only the visible original-pixel rectangle. The full
// guide remains a preview; brush footprints are rasterized on the source grid.
function paintFine() {
  const el=fineCanvas.value, base=canvas.value, sw=props.sourceWidth??0, sh=props.sourceHeight??0;
  // Stored v4 radii are in the mask's coordinates; inspect their source-image size.
  const fineStroke=props.mask.strokes?.some(s=>s.radius*(props.mask.version===4?(props.mask.scale??1):1)<.002);
  if(!el||!base||!model||!source||!props.showOverlay||!(props.fine||fineStroke)||!sw||!sh)return;
  const rect=base.getBoundingClientRect(), viewport=base.closest(".canvas-stage")?.getBoundingClientRect();
  if(!viewport||rect.width/sw<.999||rect.height/sh<.999)return;
  const x=Math.max(0,Math.floor((viewport.left-rect.left)*sw/rect.width));
  const y=Math.max(0,Math.floor((viewport.top-rect.top)*sh/rect.height));
  const right=Math.min(sw,Math.ceil((viewport.right-rect.left)*sw/rect.width));
  const bottom=Math.min(sh,Math.ceil((viewport.bottom-rect.top)*sh/rect.height));
  const cw=right-x, ch=bottom-y;
  if(cw<=0||ch<=0)return;
  const density=Math.min(1,2048/Math.max(cw,ch));
  const width=Math.max(1,Math.round(cw*density)),height=Math.max(1,Math.round(ch*density));
  el.width=width;el.height=height;
  Object.assign(el.style,{left:100*x/sw+"%",top:100*y/sh+"%",width:100*cw/sw+"%",height:100*ch/sh+"%"});
  el.dataset.sourceRect=JSON.stringify([x,y,cw,ch]);el.dataset.pixelExact=String(density===1);
  const ctx=el.getContext("2d",{willReadFrequently:true});if(!ctx)return;
  ctx.drawImage(source,x/sw*source.naturalWidth,y/sh*source.naturalHeight,cw/sw*source.naturalWidth,ch/sh*source.naturalHeight,0,0,width,height);
  const original=ctx.getImageData(0,0,width,height).data;
  ctx.clearRect(0,0,width,height);
  let weights: Float32Array;
  if(sourceHasTransparency.value) {
    // This guide was already transformed by the Worker at the destination.
    ctx.setTransform(width/cw,0,0,height/ch,-x*width/cw,-y*height/ch);
    ctx.drawImage(model,0,0,sw,sh);ctx.resetTransform();
    const pixels=ctx.getImageData(0,0,width,height).data;
    weights=new Float32Array(width*height);
    for(let i=0;i<weights.length;i++)weights[i]=original[i*4+3]!>0?Math.min(1,pixels[i*4+3]!/original[i*4+3]!):0;
  } else {
    // Canvas affine drawing adds edge coverage that the Worker does not have.
    // Read the neutral guide once, then sample pixel centres on the visible grid.
    if(fineSeedModel!==model) {
      const buffer=document.createElement("canvas");buffer.width=model.naturalWidth;buffer.height=model.naturalHeight;
      const reader=buffer.getContext("2d",{willReadFrequently:true});if(!reader)return;
      reader.drawImage(model,0,0);
      const pixels=reader.getImageData(0,0,buffer.width,buffer.height).data;
      fineSeed=new Float32Array(buffer.width*buffer.height);
      for(let i=0;i<fineSeed.length;i++)fineSeed[i]=pixels[i*4+3]!/255;
      fineSeedModel=model;
    }
    weights=transformedAlpha(fineSeed,model.naturalWidth,model.naturalHeight,props.mask,props.aspect,
      {x:x/sw,y:y/sh,width:cw/sw,height:ch/sh,outputWidth:width,outputHeight:height});
  }
  const apply=(stroke:BrushStroke)=>applyStroke(weights,{...stroke,radius:stroke.radius*Math.min(sw,sh)/Math.min(cw,ch),points:stroke.points.map(([px,py])=>[(px*sw-x)/cw,(py*sh-y)/ch])},width,height,cw/ch);
  for(const stroke of props.mask.strokes??[])apply(alphaStroke(props.mask,stroke,1,props.aspect));
  if(props.pending)apply(props.pending);
  const result = ctx.createImageData(width, height);
  writeAlphaInspection(result.data, original, weights, props.mask.inverted, props.inspection ?? "overlay");
  ctx.putImageData(result,0,0);fineVisible.value=true;
  painted.value = { source: original, weights, width, height, inverted: props.mask.inverted,
    rect: { left: x/sw, top: y/sh, right: right/sw, bottom: bottom/sh } };
}
function image(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image(); img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("蒙版预览图像无法读取，请重试。")); img.src = url;
  });
}
function pause(signal: AbortSignal, delay = 500) {
  return new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, delay); signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}
watch(identity, async (_, __, cleanup) => {
  const controller = new AbortController(), signal = controller.signal;
  cleanup(() => controller.abort());
  painted.value = null; loading.value = true; error.value = ""; model = undefined; source = undefined; cacheKey = ""; committedKey = "";
  fineSeedModel = undefined; fineSeed = new Float32Array(0);
  // A same-model guide refresh must not cancel PhotoCanvas's active drag.
  // New source/model settings and failures still disable editing.
  const currentSourceIdentity = sourceIdentity.value;
  if (readyIdentity !== currentSourceIdentity) emit("ready", false);
  schedule();
  const photoId = props.photoId, basisId = props.basisId, version = props.version, recipe = guide.value, sourceUrl = props.sourceUrl;
  try {
    // Coalesce transparent-source transform drags before submitting a render.
    if (sourceHasTransparency.value) { await pause(signal, 120); if (signal.aborted) return; }
    const hash = await recipeHash(recipe); if (signal.aborted) return;
    const ticket = await api.draft(photoId, version, basisId, recipe, "alpha-guide-" + hash, signal, "EXACT");
    if (signal.aborted) return;
    if (ticket.revisionId !== basisId || ticket.draftHash !== "alpha-guide-" + hash || ticket.previewQuality !== "EXACT") throw new Error("蒙版预览身份不匹配，请重试。");
    const deadline = Date.now() + 150000;
    while (!signal.aborted) {
      const job = await api.job(ticket.jobId, signal); if (signal.aborted) return;
      if (job.photoId !== photoId || job.revisionId !== basisId || job.request.renderKey !== ticket.renderKey || job.request.draftHash !== ticket.draftHash) throw new Error("蒙版任务身份不匹配，请重试。");
      if (["FAILED", "CANCELLED"].includes(job.state)) throw new Error(job.errorCode === "SUBJECT_NOT_FOUND" ? "未识别到所选区域，无法修边；请更换识别类别或使用手动画笔蒙版。" : "蒙版预览失败：" + (job.errorCode ?? job.state));
      if (job.state === "SUCCEEDED") {
        const artifact = job.artifacts.find(a => a.role === "PREVIEW" && a.mime === "image/png");
        if (!artifact) throw new Error("没有可用的透明蒙版预览。");
        const nextModel = await image(artifactUrl(artifact.id)); if (signal.aborted) return;
        const nextSource = await image(sourceUrl); if (signal.aborted) return;
        model = nextModel; source = nextSource; readyIdentity = currentSourceIdentity; loading.value = false; emit("ready", true); schedule(); return;
      }
      if (Date.now() >= deadline) throw new Error("蒙版预览等待超时，可稍后重试。");
      await pause(signal);
    }
  } catch (e) {
    if (signal.aborted) return;
    readyIdentity = ""; loading.value = false; error.value = e instanceof Error ? e.message : "蒙版预览失败，请重试。"; emit("ready", false);
  }
}, { immediate: true, flush: "sync" });
watch(() => [props.mask, props.pending, props.showOverlay, props.aspect, props.inspection, props.fine, props.viewKey, props.sourceWidth, props.sourceHeight], schedule, { deep: true, flush: "post" });
onMounted(() => { observer = new ResizeObserver(schedule); if (canvas.value) observer.observe(canvas.value); schedule(); });
onBeforeUnmount(() => { observer?.disconnect(); cancelAnimationFrame(frame); emit("ready", false); });
</script>
<template>
  <canvas ref="canvas" class="brush-overlay" :style="{ visibility: fineVisible ? 'hidden' : 'visible' }" data-testid="alpha-overlay" :data-inspection="inspection ?? 'overlay'" :data-ready="!loading && !error" aria-hidden="true" />
  <canvas v-if="sourceWidth && sourceHeight" v-show="fineVisible" ref="fineCanvas" class="alpha-fine-overlay" data-testid="alpha-fine-overlay" :data-inspection="inspection ?? 'overlay'" aria-hidden="true" />
  <div v-if="loading || error" class="alpha-status" role="status" data-testid="alpha-overlay-status" @pointerdown.stop>
    <span>{{ loading ? '正在读取模型选区…' : error }}</span>
    <button v-if="error" @click.stop="retry++">重试蒙版预览</button>
  </div>
</template>
<style scoped>
.alpha-fine-overlay { position: absolute; pointer-events: none; image-rendering: pixelated; }
.alpha-status { position: absolute; z-index: 9; left: 12px; top: 12px; max-width: calc(100% - 24px); padding: 8px 10px; border-radius: 6px; background: #262626eb; color: #fff; font-size: 12px; }
.alpha-status button { margin-left: 8px; }
</style>
