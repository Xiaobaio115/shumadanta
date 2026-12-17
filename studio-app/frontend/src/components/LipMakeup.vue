<script setup lang="ts">
import { useLipMakeup } from "../stores/lip-makeup";
import { useEditor } from "../stores/editor";
import { useFaceDetection } from "../stores/face-detection";
import { LIP_COLORS, lipLayerLabel } from "../domain/lip-makeup";
defineProps<{ easy?: boolean }>();
const makeup = useLipMakeup(), editor = useEditor(), faces = useFaceDetection();
async function choose(color: string) {
  if (makeup.change(color, makeup.amount) && !makeup.layers.length) await makeup.apply();
}
</script>
<template>
  <section class="lip-makeup" :class="{ easy }" aria-label="自动唇色" data-testid="lip-makeup">
    <header><h3>{{ easy ? '挑一个喜欢的唇色' : '自动唇部定位与试色' }}</h3><span>本机处理</span></header>
    <p>{{ easy ? '点击颜色即可试妆，拖动强度查看效果。' : '478 点定位，上、下唇分别生成可编辑选区。' }}</p>
    <div class="lip-colors" role="group" aria-label="唇色预设">
      <button v-for="preset in LIP_COLORS" :key="preset.color" :aria-label="'唇色 ' + preset.label" :aria-pressed="makeup.layers.length > 0 && makeup.color === preset.color" :disabled="!editor.canEdit || makeup.busy || (!makeup.layers.length && !faces.fineAvailable)" @click="choose(preset.color)">
        <i :style="{ background: preset.color }" /><span>{{ preset.label }}</span>
      </button>
    </div>
    <label class="lip-amount">唇色强度 <output>{{ Math.round(makeup.amount * 100) }}%</output>
      <input type="range" aria-label="自动唇色强度" data-testid="lip-amount" min="0" max="1" step=".01" :value="makeup.amount" :disabled="!editor.canEdit || makeup.busy || !makeup.layers.length" @input="makeup.change(makeup.color, ($event.target as HTMLInputElement).valueAsNumber)" />
    </label>
    <template v-if="!easy && makeup.layers.length">
      <label class="lip-custom">自定义唇色<input type="color" aria-label="自动唇色颜色" :value="makeup.color" :disabled="!editor.canEdit || makeup.busy" @input="makeup.change(($event.target as HTMLInputElement).value, makeup.amount)" /></label>
      <div class="lip-outlines"><button v-for="layer in makeup.layers" :key="layer.id" :disabled="!editor.canEdit || makeup.busy" @click="makeup.locate(layer.id)">编辑{{ lipLayerLabel(layer.id) }}轮廓</button></div>
    </template>
    <p v-if="makeup.busy" role="status">正在本机定位唇部…<button type="button" @click="faces.cancel">取消定位</button></p>
    <p v-else-if="makeup.error" class="lip-error" role="alert">{{ makeup.error }}</p>
    <p v-else-if="makeup.message" role="status" data-testid="lip-status">{{ makeup.message }}</p>
    <p v-if="!faces.fineAvailable && !makeup.layers.length">本机定位暂不可用。<button :disabled="faces.capabilityBusy" @click="faces.refreshCapability">重新检查</button></p>
    <p v-if="makeup.mixed">已分别调整上下唇；拖动强度或选择颜色会统一更新现有唇色选区。</p>
    <p v-if="!easy">初始选区避开口腔，不向外羽化。侧脸、遮挡或张嘴时请放大检查轮廓。</p>
    <button v-if="makeup.layers.length" class="lip-remove" :disabled="!editor.canEdit || makeup.busy" @click="makeup.remove">移除自动唇色</button>
  </section>
</template>
<style scoped>
.lip-makeup { display: grid; gap: 10px; padding-bottom: 14px; border-bottom: 1px solid var(--border); }
.lip-makeup header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.lip-makeup h3 { margin: 0; font-size: 13px; }
.lip-makeup header span, .lip-makeup p { color: var(--muted); font-size: 11px; line-height: 1.55; margin: 0; }
.lip-colors { display: flex; gap: 8px; }
.lip-colors button { display: flex; align-items: center; gap: 6px; flex: 1; padding: 9px 5px; justify-content: center; }
.lip-colors button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); }
.lip-colors i { width: 18px; height: 18px; border-radius: 50%; }
.lip-amount { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; font-size: 12px; }
.lip-amount input { width: 100%; accent-color: var(--accent); }
.lip-custom { display: flex; justify-content: space-between; align-items: center; font-size: 12px; }
.lip-custom input { width: 42px; height: 28px; padding: 2px; }
.lip-outlines { display: flex; flex-wrap: wrap; gap: 6px; }
.lip-outlines button { font-size: 11px; }
.lip-makeup .lip-error { color: var(--error); }
.lip-remove { justify-self: start; }
.easy .lip-colors button { flex-direction: column; border-radius: 12px; padding: 12px; }
.easy .lip-colors i { width: 30px; height: 30px; }
</style>
