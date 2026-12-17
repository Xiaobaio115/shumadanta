<script setup lang="ts">
import { computed, useId } from "vue";
import { useEditor } from "../stores/editor";
import { useWorkspace } from "../stores/workspace";
import SuperResolutionControls from "./SuperResolutionControls.vue";
import DetailLoupe from "./DetailLoupe.vue";
import DraftActions from "./DraftActions.vue";

defineProps<{ easy?: boolean }>();
const editor = useEditor();
const panelId = useId();
const ws = useWorkspace();
const protectedClarity = computed(() => editor.active?.draft.detail.clarityMethod === "CLARITY_PROTECTED_V1");
const protectedReady = computed(() => ws.capabilities?.tools.some(tool => tool.toolId === "CLARITY_PROTECTED_V1" && tool.availability === "READY") ?? false);
function toggleProtection() {
  if (!editor.canEdit || (!protectedClarity.value && !protectedReady.value)) return;
  editor.update(recipe => {
    if (protectedClarity.value) delete recipe.detail.clarityMethod;
    else recipe.detail.clarityMethod = "CLARITY_PROTECTED_V1";
  });
}
const fields = [
  { key: "denoise", label: "基础降噪", easyLabel: "减少颗粒" },
  { key: "clarity", label: "清晰度", easyLabel: "增强纹理" },
  { key: "color-denoise", label: "彩色降噪", easyLabel: "去除彩色噪点" },
] as const;
type DetailKey = (typeof fields)[number]["key"];
function value(key: DetailKey) {
  const detail = editor.active?.draft.detail;
  return (key === "color-denoise" ? detail?.colorDenoise?.amount : detail?.[key]) ?? 0;
}
function percent(key: DetailKey) {
  return `${Math.round(value(key) * 100)}%`;
}
function change(key: DetailKey, event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  const amount = input.valueAsNumber;
  if (!Number.isFinite(amount) || !input.validity.valid || amount === value(key)) return;
  editor.update(recipe => {
    if (key === "color-denoise") recipe.detail.colorDenoise = { method: "CHROMA_LOCAL_V1", amount };
    else recipe.detail[key] = amount;
  });
}
function restoreNumber(key: DetailKey, event: FocusEvent) {
  (event.currentTarget as HTMLInputElement).value = String(value(key));
}
</script>
<template>
  <section aria-label="细节增强" class="creative-parameters">
    <p class="mask-hint">{{ easy ? '拖动可预览，0% 为关闭。' : '基础降噪平滑细小噪点，清晰度增强局部纹理。参数即时预览。' }}</p>
    <DetailLoupe v-if="!easy && ws.mode === 'studio' && editor.active" :key="editor.active.photo.id" />
    <fieldset :disabled="!editor.canEdit">
      <template v-for="field in fields" :key="field.key">
        <div class="mask-field">
          <label :for="`${panelId}-${field.key}`">{{ easy ? field.easyLabel : field.label }}</label>
          <span v-if="easy" aria-hidden="true" class="detail-percent" :data-testid="'detail-' + field.key + '-value'">{{ percent(field.key) }}</span>
          <input v-else type="number" :aria-label="field.label + '数值'" :data-testid="'detail-' + field.key"
            min="0" max="1" step=".01" :value="value(field.key)" @input="change(field.key, $event)" @blur="restoreNumber(field.key, $event)" />
        </div>
        <input :id="`${panelId}-${field.key}`" type="range" :data-testid="'detail-' + field.key + '-range'"
          min="0" max="1" step=".01" :value="value(field.key)" :aria-valuetext="easy ? percent(field.key) : undefined" @input="change(field.key, $event)" />
        <div v-if="field.key === 'clarity'" class="clarity-protection">
          <button type="button" data-testid="clarity-protection-toggle" :aria-pressed="protectedClarity"
            :disabled="!editor.canEdit || (!protectedClarity && !protectedReady)" @click="toggleProtection">
            {{ easy ? '自然纹理' : '清晰度 · 保护细节' }}{{ protectedClarity ? ' · 已开启' : ' · 开启' }}
          </button>
          <p class="mask-hint">{{ easy ? '减少增强纹理时的颗粒和亮边，拖动上方滑杆即可预览。' : '抑制弱纹理区域的过度增强，并限制边缘亮暗越界。使用原尺寸计算；强度为 0 时关闭清晰度。' }}</p>
          <p v-if="!protectedReady" role="status" class="mask-hint">保护细节服务尚未就绪{{ protectedClarity ? '，可以关闭后继续使用基础清晰度。' : '。' }}</p>
        </div>
      </template>
      <p class="mask-hint">{{ easy ? '去噪太强可能抹掉发丝或布料的细节。' : '彩色降噪单独抑制色彩噪点，保留亮度颗粒。原尺寸计算后预览，强度过高可能减弱细小色彩纹理。' }}</p>
    </fieldset>
    <SuperResolutionControls :easy="easy" />
    <DraftActions />
  </section>
</template>
<style scoped>
.clarity-protection { display: grid; gap: 6px; margin-bottom: 12px; }
.clarity-protection button { justify-self: start; padding: 6px 9px; border: 1px solid var(--border); border-radius: 5px; background: transparent; color: inherit; }
.clarity-protection button[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
.clarity-protection button:disabled { opacity: .45; }
.detail-percent { font-variant-numeric: tabular-nums; }
</style>
