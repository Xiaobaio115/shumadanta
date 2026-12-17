<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useDetailPreview } from "../composables/useDetailPreview";
import { useDisplayDensity } from "../composables/useDisplayDensity";
import type { LocalRetouch } from "../api/types";
import { skinFocus, skinRecipe, sharesProtection } from "../domain/skin-region";
import { detailBox, detailRecipe } from "../domain/detail-region";
import { framingKey } from "../domain/overlay-transform";
import { draftFaceJob, useEditor } from "../stores/editor";
import Icon from "./Icon.vue";

const props = defineProps<{ skin?: LocalRetouch }>();
const prefix = computed(() => props.skin ? "skin" : "detail");
const editor = useEditor(), density = useDisplayDensity();
const doc = computed(() => editor.active);
const open = ref(false), bypass = ref(false);
const anchor = computed(() => props.skin && doc.value ? skinFocus(doc.value.photo, doc.value.draft, props.skin) : null);
const manual = ref<{ x: number; y: number } | null>(null);
const point = computed(() => manual.value ?? anchor.value ?? { x: .5, y: .5 });
const shared = computed(() => props.skin && doc.value && sharesProtection(doc.value.draft, props.skin));
const bypassLabel = computed(() => props.skin ? "关闭本层柔肤" : "关闭两项降噪");
const box = computed(() => doc.value && detailBox(doc.value.photo, doc.value.draft, point.value));
const ready = computed(() => !!doc.value?.previewUrl && doc.value.previewFraming === framingKey(doc.value.draft));
const denoised = computed(() => !!(doc.value?.draft.detail.denoise || doc.value?.draft.detail.colorDenoise?.amount));
const frame = computed(() => {
  const b = box.value;
  return b && { left: 100*b.left/b.fullWidth+'%', top: 100*b.top/b.fullHeight+'%',
    width: 100*b.width/b.fullWidth+'%', height: 100*b.height/b.fullHeight+'%' };
});
const clamp = (n: number) => Math.min(1, Math.max(0, n));
function pick(e: MouseEvent) {
  if (!e.detail) { manual.value = null; return; }
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  if (r.width && r.height) manual.value = { x: clamp((e.clientX-r.left)/r.width), y: clamp((e.clientY-r.top)/r.height) };
}
function nudge(e: KeyboardEvent) {
  const b = box.value;
  if (!b || e.ctrlKey || e.metaKey || e.altKey) return;
  const d = e.shiftKey ? 64 : 8;
  const dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0;
  const dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0;
  if (!dx && !dy) return;
  e.preventDefault(); e.stopPropagation();
  manual.value = { x: clamp((b.left+b.width/2+dx+.5)/b.fullWidth), y: clamp((b.top+b.height/2+dy+.5)/b.fullHeight) };
}
watch([open, () => doc.value?.generation, () => doc.value?.basisId], () => { bypass.value = false; });
const { url, error, status, failedImage, retry } = useDetailPreview(() => {
  const current = doc.value, bounds = box.value, center = point.value;
  if (!open.value || !current || !bounds || !editor.canEdit || !ready.value) return null;
  const { id: photoId, version } = current.photo, basisRevisionId = current.basisId;
  const draft = current.draft, skip = bypass.value, layer = props.skin;
  return { delay: skip ? 100 : 600, prepare() {
    const recipe = layer ? skinRecipe(draft, layer.id, skip) : detailRecipe(draft, skip);
    return { photoId, version, basisRevisionId, recipe, proof: draftFaceJob(current, recipe), center, bounds };
  } };
});
</script>
<template>
  <section v-if="box && doc" class="loupe" :aria-label="skin ? '柔肤局部检查' : '原尺寸局部检查'">
    <button class="toggle" :data-testid="prefix + '-loupe'" :aria-expanded="open" :disabled="!open && !editor.canEdit" @click="open = !open">
      <Icon name="Focus" :size="15" />{{ skin ? '柔肤对照' : '原尺寸检查' }} <small>{{ open ? '收起' : '100%' }}</small>
    </button>
    <template v-if="open">
      <template v-if="ready && editor.canEdit">
        <button type="button" class="map" :data-testid="prefix + '-map'" :aria-label="skin ? '点击选取局部，方向键移动，回车重新定位' : '点击选取局部，方向键移动，回车居中'" @keydown="nudge" @click="pick">
          <img :src="doc.previewUrl" alt="" draggable="false" />
          <i :style="frame || undefined" />
        </button>
        <div class="info"><span>{{ box.width }} × {{ box.height }} px</span><span aria-live="polite">X {{ box.left }}　Y {{ box.top }}</span></div>
        <div class="viewer" :style="{ height: box.height/density+'px' }">
          <img v-if="url" :key="url" :data-testid="prefix + '-pixels'" :src="url" :alt="bypass ? bypassLabel + '后的局部' : '当前成片局部'"
            :style="{ width: box.width/density+'px', height: box.height/density+'px' }" @error="failedImage" />
          <div v-else-if="error" role="alert">{{ error }} <button @click="retry++">重试</button></div>
          <span v-else role="status">{{ status }}</span>
        </div>
        <div v-if="skin ? skin.enabled && skin.params.amount > 0 : denoised" class="compare">
          <button :data-testid="prefix + '-current'" :aria-pressed="!bypass" @click="bypass = false">当前效果</button>
          <button :data-testid="prefix + '-bypass'" :aria-pressed="bypass" @click="bypass = true">{{ bypassLabel }}</button>
        </div>
        <template v-if="skin">
          <p class="mask-hint" v-if="!skin.enabled || !skin.params.amount">本层已停用或强度为零，仅显示当前成片。</p>
          <p class="mask-hint" v-else-if="shared">本层参与多人五官保护，关闭后重叠区域的保护效果也会变化。</p>
          <p class="mask-hint">{{ anchor ? '回车返回初始位置。液化后请手动校准。' : '未定位到可见取样点，默认居中。' }}点击小图取景，方向键微调。对照仅影响此处的 100% 预览。</p>
        </template>
        <p v-else class="mask-hint">点击小图取景，方向键微调。按成片像素 100% 显示，{{ bypass ? '仅此处关闭基础和彩色降噪，草稿不变。' : '大图需等待全图计算。' }}</p>
      </template>
      <p v-else role="status" class="mask-hint">{{ doc.previewError || '等待当前构图就绪…' }}</p>
    </template>
  </section>
</template>
<style scoped>
.loupe { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; margin: 10px 0 16px; }
.toggle { justify-content: flex-start; }
.toggle small { margin-left: auto; color: var(--muted); }
.toggle[aria-expanded=true], .compare [aria-pressed=true] { color: var(--accent); border-color: var(--accent); }
.map { position: relative; display: block; justify-self: center; min-height: 0; max-width: 100%; padding: 0; border: none; border-radius: 0; cursor: crosshair; }
.map img { display: block; width: auto; height: auto; max-height: 112px; max-width: 100%; }
.map i { position: absolute; border: 1px solid var(--accent); box-shadow: 0 0 0 1px #000a, inset 0 0 0 1px #0008; pointer-events: none; }
.info, .compare { display: flex; justify-content: space-between; gap: 5px; }
.info { color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.viewer { display: grid; place-items: safe center; overflow: auto; min-height: 52px; background: #191919; font-size: 12px; text-align: center; }
.viewer img { max-width: none; image-rendering: pixelated; }
.compare button { flex: 1; padding-inline: 5px; font-size: 12px; }
</style>
