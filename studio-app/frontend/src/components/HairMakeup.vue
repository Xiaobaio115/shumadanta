<script setup lang="ts">
import { useHairMakeup } from "../stores/hair-makeup";
import { useEditor } from "../stores/editor";
import { HAIR_COLORS } from "../domain/hair-makeup";
defineProps<{ easy?: boolean }>();
const hair = useHairMakeup(), editor = useEditor();
</script>
<template>
  <section class="hair-makeup" :class="{ easy }" aria-label="自动发色" data-testid="hair-makeup">
    <header><h3>{{ easy ? '试试新发色' : '头发识别与试色' }}</h3><span>本机处理</span></header>
    <p>{{ easy ? '选颜色，拖动强度，直接看效果。' : '只为识别出的头发着色，保留原有发丝明暗。' }}</p>
    <div class="hair-colors" role="group" aria-label="发色预设">
      <button v-for="preset in HAIR_COLORS" :key="preset.color" :aria-label="'发色 ' + preset.label" :aria-pressed="!!hair.layer && hair.color === preset.color" :disabled="!editor.canEdit || (!hair.layer && !hair.available)" @click="hair.change(preset.color, hair.amount)">
        <i :style="{ background: preset.color }" /><span>{{ preset.label }}</span>
      </button>
    </div>
    <label class="hair-amount">发色强度 <output>{{ Math.round(hair.amount * 100) }}%</output>
      <input type="range" aria-label="自动发色强度" data-testid="hair-amount" min="0" max="1" step=".01" :value="hair.amount" :disabled="!editor.canEdit || !hair.layer" @input="hair.change(hair.color, ($event.target as HTMLInputElement).valueAsNumber)" />
    </label>
    <template v-if="hair.layer">
      <div v-if="!easy" class="hair-advanced">
        <label>自定义发色<input type="color" aria-label="自动发色颜色" :value="hair.color" :disabled="!editor.canEdit" @input="hair.change(($event.target as HTMLInputElement).value, hair.amount)" /></label>
        <label><span>边缘柔化 <output>{{ +(hair.layer.mask.feather * 100).toFixed(1) }}%</output></span><input type="range" aria-label="发色边缘柔化" min="0" max="5" step=".1" :value="hair.layer.mask.feather * 100" :disabled="!editor.canEdit" @input="hair.configure({ feather: ($event.target as HTMLInputElement).valueAsNumber / 100 })" /></label>
        <label><span>保留原有明暗</span><input type="checkbox" aria-label="发色保留原有明暗" :checked="hair.layer.params.preserveLuminance" :disabled="!editor.canEdit" @change="hair.configure({ preserveLuminance: ($event.target as HTMLInputElement).checked })" /></label>
      </div>
      <div class="hair-actions">
        <button :aria-pressed="hair.layer.enabled" :disabled="!editor.canEdit" @click="hair.configure({ enabled: !hair.layer.enabled })">{{ hair.layer.enabled ? '暂时关闭发色' : '显示发色效果' }}</button>
        <button :disabled="!editor.canEdit" @click="hair.remove">移除自动发色</button>
      </div>
      <p v-if="!hair.layer.enabled">发色已暂时关闭；选择颜色后可点击「显示发色效果」查看。</p>
      <p v-if="editor.active?.previewState" role="status" data-testid="hair-status">正在生成照片预览…</p>
      <p v-else-if="!hair.previewError" data-testid="hair-status">发色已写入草稿，可撤销或保存版本。</p>
    </template>
    <p v-if="hair.error || hair.previewError" class="hair-error" role="alert">{{ hair.error || hair.previewError }}</p>
    <p v-if="!hair.available && !hair.layer">头发识别暂不可用。<button :disabled="hair.checking" @click="hair.refreshCapability">重新检查发色服务</button></p>
    <p>{{ easy ? '多人照片会同时试色；深色头发的变化较柔和。' : '作用于照片中全部识别出的头发。深色头发变化较弱；边缘柔化可能影响周围皮肤，请放大检查。' }}</p>
    <p v-if="!easy">发色蒙版由本机模型生成；在「蒙版与图层」中可查看选区并补选、擦除修边。</p>
  </section>
</template>
<style scoped>
.hair-makeup { display: grid; gap: 10px; padding: 14px 0; border-bottom: 1px solid var(--border); }
.hair-makeup header { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.hair-makeup h3 { font-size: 13px; margin: 0; }
.hair-makeup p, .hair-makeup header span { margin: 0; color: var(--muted); font-size: 11px; line-height: 1.55; }
.hair-colors { display: flex; gap: 8px; }
.hair-colors button { display: flex; flex: 1; gap: 6px; align-items: center; justify-content: center; padding: 9px 5px; }
.hair-colors button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); }
.hair-colors i { width: 18px; height: 18px; border-radius: 50%; }
.hair-amount { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; font-size: 12px; }
.hair-amount input { width: 100%; }
.hair-makeup input { accent-color: var(--accent); }
.hair-advanced { display: grid; gap: 10px; }
.hair-advanced label { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-size: 12px; }
.hair-advanced input[type="color"] { width: 42px; height: 28px; padding: 2px; }
.hair-advanced input[type="range"] { min-width: 0; width: 50%; }
.hair-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.hair-makeup .hair-error { color: var(--error); }
.easy .hair-colors button { flex-direction: column; padding: 12px; border-radius: 12px; }
.easy .hair-colors i { width: 30px; height: 30px; }
</style>
