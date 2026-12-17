<script setup lang="ts">
import { useEyeshadowMakeup } from "../stores/eyeshadow-makeup";
import { useEditor } from "../stores/editor";
import { useFaceDetection } from "../stores/face-detection";
import { EYESHADOW_COLORS, eyeshadowLayerLabel } from "../domain/eyeshadow-makeup";
defineProps<{ easy?: boolean }>();
const makeup = useEyeshadowMakeup(), editor = useEditor(), faces = useFaceDetection();
async function choose(color: string) {
  if (makeup.change(color, makeup.amount) && !makeup.layers.length) await makeup.apply();
}
</script>
<template>
  <section class="eyeshadow-makeup" :class="{ easy }" aria-label="自动眼影" data-testid="eyeshadow-makeup">
    <header><h3>{{ easy ? '给眼睛添一点色彩' : '自动眼影与轮廓修正' }}</h3><span>本机处理</span></header>
    <p>{{ easy ? '选择颜色，拖动强度查看变化。' : '依据眼睛与眉部轮廓生成上眼睑选区。' }}</p>
    <div class="eyeshadow-colors" role="group" aria-label="眼影预设">
      <button v-for="preset in EYESHADOW_COLORS" :key="preset.color" :aria-label="'眼影 ' + preset.label" :aria-pressed="makeup.layers.length > 0 && makeup.color === preset.color" :disabled="!editor.canEdit || makeup.busy || (!makeup.layers.length && !faces.fineAvailable)" @click="choose(preset.color)">
        <i :style="{ background: preset.color }" /><span>{{ preset.label }}</span>
      </button>
    </div>
    <label class="eyeshadow-amount">眼影强度 <output>{{ Math.round(makeup.amount * 100) }}%</output>
      <input type="range" aria-label="自动眼影强度" data-testid="eyeshadow-amount" min="0" max="1" step=".01" :value="makeup.amount" :disabled="!editor.canEdit || makeup.busy || !makeup.layers.length" @input="makeup.change(makeup.color, ($event.target as HTMLInputElement).valueAsNumber)" />
    </label>
    <template v-if="!easy && makeup.layers.length">
      <label class="eyeshadow-custom">自定义眼影<input type="color" aria-label="自动眼影颜色" :value="makeup.color" :disabled="!editor.canEdit || makeup.busy" @input="makeup.change(($event.target as HTMLInputElement).value, makeup.amount)" /></label>
      <label class="eyeshadow-luminance"><input type="checkbox" aria-label="眼影保留明暗" :checked="makeup.preserveLuminance" :disabled="!editor.canEdit || makeup.busy" @change="makeup.configure(($event.target as HTMLInputElement).checked)" />保留原有明暗</label>
      <div class="eyeshadow-outlines"><button v-for="layer in makeup.layers" :key="layer.id" :disabled="!editor.canEdit || makeup.busy" @click="makeup.locate(layer.id)">编辑{{ eyeshadowLayerLabel(layer.id) }}轮廓</button></div>
    </template>
    <p v-if="makeup.busy" role="status">正在本机定位眼睑…<button type="button" @click="faces.cancel">取消定位</button></p>
    <p v-else-if="makeup.error" class="eyeshadow-error" role="alert">{{ makeup.error }}</p>
    <p v-else-if="makeup.message" role="status" data-testid="eyeshadow-status">{{ makeup.message }}</p>
    <p v-if="!faces.fineAvailable && !makeup.layers.length">本机定位暂不可用。<button :disabled="faces.capabilityBusy" @click="faces.refreshCapability">重新检查</button></p>
    <p v-if="makeup.mixed">现有眼影选区分别调整过；换色或拖动强度将统一更新。</p>
    <p v-if="makeup.inactive">部分眼影层已停用，换色不会重新启用；可在专业模式的蒙版列表中恢复。</p>
    <p>{{ easy ? '适合眼睑清晰的正面照；侧脸或遮挡时，可在专业模式修正范围。' : '初始范围避开定位到的眼睛与眉部。闭眼、眼镜、侧脸及遮挡需要放大检查；可拖动顶点修正。' }}</p>
    <button v-if="makeup.layers.length" class="eyeshadow-remove" :disabled="!editor.canEdit || makeup.busy" @click="makeup.remove">移除自动眼影</button>
  </section>
</template>
<style scoped>
.eyeshadow-makeup { display: grid; gap: 10px; padding-bottom: 14px; border-bottom: 1px solid var(--border); }
.eyeshadow-makeup header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.eyeshadow-makeup h3 { margin: 0; font-size: 13px; }
.eyeshadow-makeup header span, .eyeshadow-makeup p { color: var(--muted); font-size: 11px; line-height: 1.55; margin: 0; }
.eyeshadow-colors { display: flex; gap: 8px; }
.eyeshadow-colors button { display: flex; align-items: center; gap: 6px; flex: 1; padding: 9px 5px; justify-content: center; }
.eyeshadow-colors button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); }
.eyeshadow-colors i { width: 18px; height: 18px; border-radius: 50%; }
.eyeshadow-amount { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; font-size: 12px; }
.eyeshadow-amount input { width: 100%; accent-color: var(--accent); }
.eyeshadow-custom { display: flex; justify-content: space-between; align-items: center; font-size: 12px; }
.eyeshadow-custom input { width: 42px; height: 28px; padding: 2px; }
.eyeshadow-luminance { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.eyeshadow-outlines { display: flex; flex-wrap: wrap; gap: 6px; }
.eyeshadow-outlines button { font-size: 11px; }
.eyeshadow-makeup .eyeshadow-error { color: var(--error); }
.eyeshadow-remove { justify-self: start; }
.easy .eyeshadow-colors button { flex-direction: column; border-radius: 12px; padding: 12px; }
.easy .eyeshadow-colors i { width: 30px; height: 30px; }
</style>
