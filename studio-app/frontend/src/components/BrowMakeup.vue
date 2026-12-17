<script setup lang="ts">
import { useBrowMakeup } from "../stores/brow-makeup";
import { useEditor } from "../stores/editor";
import { useFaceDetection } from "../stores/face-detection";
import { BROW_COLORS, browLayerLabel } from "../domain/brow-makeup";
defineProps<{ easy?: boolean }>();
const makeup = useBrowMakeup(), editor = useEditor(), faces = useFaceDetection();
async function choose(color: string) {
  if (makeup.change(color, makeup.amount) && !makeup.layers.length) await makeup.apply();
}
</script>
<template>
  <section class="brow-makeup" :class="{ easy }" aria-label="自动眉色" data-testid="brow-makeup">
    <header><h3>{{ easy ? '让眉色更协调' : '自动眉部定位与试色' }}</h3><span>本机处理</span></header>
    <p>{{ easy ? '选择颜色，拖动强度查看变化。' : '478 点辅助定位，左右眉分别生成可编辑选区。' }}</p>
    <div class="brow-colors" role="group" aria-label="眉色预设">
      <button v-for="preset in BROW_COLORS" :key="preset.color" :aria-label="'眉色 ' + preset.label" :aria-pressed="makeup.layers.length > 0 && makeup.color === preset.color" :disabled="!editor.canEdit || makeup.busy || (!makeup.layers.length && !faces.fineAvailable)" @click="choose(preset.color)">
        <i :style="{ background: preset.color }" /><span>{{ preset.label }}</span>
      </button>
    </div>
    <label class="brow-amount">眉色强度 <output>{{ Math.round(makeup.amount * 100) }}%</output>
      <input type="range" aria-label="自动眉色强度" data-testid="brow-amount" min="0" max="1" step=".01" :value="makeup.amount" :disabled="!editor.canEdit || makeup.busy || !makeup.layers.length" @input="makeup.change(makeup.color, ($event.target as HTMLInputElement).valueAsNumber)" />
    </label>
    <template v-if="!easy && makeup.layers.length">
      <label class="brow-custom">自定义眉色<input type="color" aria-label="自动眉色颜色" :value="makeup.color" :disabled="!editor.canEdit || makeup.busy" @input="makeup.change(($event.target as HTMLInputElement).value, makeup.amount)" /></label>
      <label class="brow-luminance"><input type="checkbox" aria-label="眉色保留明暗" :checked="makeup.preserveLuminance" :disabled="!editor.canEdit || makeup.busy" @change="makeup.configure(($event.target as HTMLInputElement).checked)" />保留原有明暗</label>
      <div class="brow-outlines"><button v-for="layer in makeup.layers" :key="layer.id" :disabled="!editor.canEdit || makeup.busy" @click="makeup.locate(layer.id)">编辑{{ browLayerLabel(layer.id) }}轮廓</button></div>
    </template>
    <p v-if="makeup.busy" role="status">正在本机定位眉部…<button type="button" @click="faces.cancel">取消定位</button></p>
    <p v-else-if="makeup.error" class="brow-error" role="alert">{{ makeup.error }}</p>
    <p v-else-if="makeup.message" role="status" data-testid="brow-status">{{ makeup.message }}</p>
    <p v-if="!faces.fineAvailable && !makeup.layers.length">本机定位暂不可用。<button :disabled="faces.capabilityBusy" @click="faces.refreshCapability">重新检查</button></p>
    <p v-if="makeup.mixed">现有眉色选区分别调整过；换色或拖动强度将统一更新。</p>
    <p v-if="makeup.inactive">部分眉色层已停用，换色不会重新启用；可在专业模式的蒙版列表中恢复。</p>
    <p>{{ easy ? '适合眉部清晰的正面照；侧脸或遮挡时，可在专业模式修正范围。' : '初始范围来自眉部轮廓，可能包含眉部皮肤。请放大检查并拖动顶点修正；不生成眉毛。' }}</p>
    <button v-if="makeup.layers.length" class="brow-remove" :disabled="!editor.canEdit || makeup.busy" @click="makeup.remove">移除自动眉色</button>
  </section>
</template>
<style scoped>
.brow-makeup { display: grid; gap: 10px; padding-bottom: 14px; border-bottom: 1px solid var(--border); }
.brow-makeup header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.brow-makeup h3 { margin: 0; font-size: 13px; }
.brow-makeup header span, .brow-makeup p { color: var(--muted); font-size: 11px; line-height: 1.55; margin: 0; }
.brow-colors { display: flex; gap: 8px; }
.brow-colors button { display: flex; align-items: center; gap: 6px; flex: 1; padding: 9px 5px; justify-content: center; }
.brow-colors button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); }
.brow-colors i { width: 18px; height: 18px; border-radius: 50%; }
.brow-amount { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; font-size: 12px; }
.brow-amount input { width: 100%; accent-color: var(--accent); }
.brow-custom { display: flex; justify-content: space-between; align-items: center; font-size: 12px; }
.brow-custom input { width: 42px; height: 28px; padding: 2px; }
.brow-luminance { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.brow-outlines { display: flex; flex-wrap: wrap; gap: 6px; }
.brow-outlines button { font-size: 11px; }
.brow-makeup .brow-error { color: var(--error); }
.brow-remove { justify-self: start; }
.easy .brow-colors button { flex-direction: column; border-radius: 12px; padding: 12px; }
.easy .brow-colors i { width: 30px; height: 30px; }
</style>
