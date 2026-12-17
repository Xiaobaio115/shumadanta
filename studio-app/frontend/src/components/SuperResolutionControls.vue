<script setup lang="ts">
import { computed } from "vue";
import { useEditor } from "../stores/editor";
import { useWorkspace } from "../stores/workspace";
import { superResolutionPlan, SUPER_RESOLUTION_MODEL } from "../domain/super-resolution";
defineProps<{ easy?: boolean }>();
const editor = useEditor(), ws = useWorkspace();
const enabled = computed(() => editor.active?.draft.detail.superResolution.enabled ?? false);
const ready = computed(() => ws.capabilities?.tools.some(t => t.toolId === "SUPER_RESOLUTION" && t.availability === "READY") ?? false);
const plan = computed(() => editor.active ? superResolutionPlan(editor.active.photo, editor.active.draft, ws.capabilities?.worker) : null);
const size = computed(() => plan.value && ({ width: plan.value.width, height: plan.value.height }));
const proposed = computed(() => size.value && ({ width: size.value.width * 2, height: size.value.height * 2 }));
const outputPixels = computed(() => plan.value?.outputPixels ?? 0);
const safePixels = computed(() => plan.value?.limit?.pixels ?? 0);
const reduction = computed(() => plan.value?.fit && size.value
  ? Math.round((1 - plan.value.fit.width * plan.value.fit.height / (size.value.width * size.value.height)) * 100)
  : 0);
const overLimitText = computed(() => {
  switch (plan.value?.limit?.reason) {
    case "source": return "原图超过本机解码上限，裁剪也需要先读取整张原图。";
    case "memory": return "2× 放大所需内存超过本机处理预算。";
    default: return "2× 输出超过本机像素上限。";
  }
});
function toggle() {
  if (!editor.canEdit || (!enabled.value && (!ready.value || plan.value?.blocked))) return;
  editor.update(r => { r.detail.superResolution = enabled.value ? { enabled: false, scale: 2, modelId: null } : { enabled: true, scale: 2, modelId: SUPER_RESOLUTION_MODEL }; });
}
function fit() {
  const crop = plan.value?.fit?.crop;
  if (!editor.canEdit || !crop || !ready.value) return;
  editor.crop(crop);
}
</script>
<template>
  <section class="super-resolution" aria-label="2倍超分">
    <div class="sr-heading"><div><h3>{{ easy ? '放大，更清晰' : '2× 模型超分' }}</h3><p>{{ easy ? '按照片比例放大 2 倍' : '宽高各放大 2 倍' }}</p></div><button data-testid="super-resolution-toggle" :aria-pressed="enabled" :disabled="!editor.canEdit || (!enabled && (!ready || !!plan?.blocked))" @click="toggle">{{ enabled ? '已开启 · 关闭' : '开启 2×' }}</button></div>
    <p v-if="size && proposed" class="sr-size" data-testid="super-resolution-size">{{ size.width }} × {{ size.height }} <span aria-hidden="true">→</span> {{ proposed.width }} × {{ proposed.height }} px</p>
    <div v-if="!easy && plan?.blocked" role="status" class="sr-warning" data-testid="super-resolution-warning">
      <strong>{{ overLimitText }}</strong>
      <p v-if="plan.limit?.reason !== 'source'">预计输出 {{ (outputPixels / 1_000_000).toFixed(2) }} MP，本机上限约 {{ (safePixels / 1_000_000).toFixed(2) }} MP。实际可用内存不足时仍可能失败。</p>
      <p v-if="plan.fit">居中裁至 {{ plan.fit.width }} × {{ plan.fit.height }} px，约裁去当前画面面积的 {{ reduction }}%。可撤销。</p>
      <p v-else>请换用较小的原图或关闭超分。</p>
      <button v-if="plan.fit" type="button" data-testid="super-resolution-fit" :disabled="!editor.canEdit || !ready" @click="fit">居中裁到可处理尺寸</button>
    </div>
    <p v-if="!easy && enabled && !plan?.blocked" role="status" class="mask-hint">已进入草稿，可撤销。预览按原尺寸处理，完成后自动更新；保存版本后导出放大图片。</p>
    <p v-if="!ready" role="status" class="mask-hint">本机 2× 模型尚未就绪，暂不可开启。</p>
    <div v-if="!easy" data-testid="super-resolution-professional" class="sr-notes"><p>FSRCNN · CPU · 8-bit sRGB</p><p>先完成裁剪与旋转，再放大，最后绘制文字和贴纸。快速预览也使用全尺寸推理。</p><p>模型估计亮度细节；不能保证恢复真实缺失细节。</p></div>
    <p v-else-if="plan?.blocked" role="status" class="easy-sr-warning" data-testid="super-resolution-warning">{{ plan.fit ? '照片太大，请先用“裁剪”保留想放大的部分。' : '这张照片暂时无法放大，请换用较小的原图。' }}</p>
    <p v-else-if="easy" class="mask-hint">适合较小的照片。处理可能稍慢，效果取决于原图。</p>
  </section>
</template>
<style scoped>
.super-resolution { padding-block: 16px; border-top: 1px solid var(--border); display: grid; gap: 10px; }
.sr-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
h3 { margin: 0; font-size: 14px; font-weight: 600; }
p { margin: 0; }
.sr-heading p, .sr-notes { color: var(--text-muted); font-size: 11px; line-height: 1.65; }
button { padding: 7px 10px; border: 1px solid var(--border); border-radius: 5px; background: transparent; color: inherit; white-space: nowrap; }
button[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
button:disabled { opacity: .45; }
.sr-size { font-size: 12px; font-variant-numeric: tabular-nums; }
.sr-size span { padding-inline: 6px; color: var(--text-muted); }
.sr-warning, .easy-sr-warning { display: grid; gap: 7px; padding: 10px; border: 1px solid var(--border); border-radius: 6px; font-size: 12px; line-height: 1.5; }
.sr-warning strong { color: var(--text); }
.sr-warning p, .easy-sr-warning { color: var(--text-muted); }
.sr-warning button { justify-self: start; color: var(--accent); }
.sr-notes { display: grid; gap: 6px; }
</style>
