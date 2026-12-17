<script setup lang="ts">
import { computed } from "vue";
import { usePortraitDetails } from "../stores/portrait-details";
import { useMasks } from "../stores/masks";
import { PORTRAIT_DETAILS, portraitDetailFields, portraitDetailLabel, portraitDetailValue } from "../domain/portrait-details";
const details = usePortraitDetails(), masks = useMasks();
const fields = computed(() => portraitDetailFields(details.kind));
const hint = computed(() => PORTRAIT_DETAILS.find(item => item.kind === details.kind)?.hint);
const empty = computed(() => details.selected?.mask.kind === "BRUSH" && !details.selected.mask.strokes.length);
</script>
<template>
  <section class="portrait-details" aria-label="牙齿、眼睛与腮红" data-testid="portrait-details">
    <header><h3>牙齿、眼睛与腮红</h3><span>手工涂选</span></header>
    <p>先选功能，再用小画笔涂选目标。不会自动识别牙齿、眼睛或脸颊；新建时不改变画面。</p>
    <div class="detail-entries" role="group" aria-label="新建人像细节区域">
      <button v-for="item in PORTRAIT_DETAILS" :key="item.kind" type="button" :data-testid="'portrait-detail-add-' + item.kind" :disabled="!details.canAdd" @click="details.start(item.kind)">新建{{ item.label }}</button>
    </div>
    <p v-if="masks.layers.length >= 8" role="status">已达8个局部调整上限，请先删除不需要的区域。</p>
    <label v-if="details.layers.length" class="detail-select">已建区域
      <select aria-label="人像细节区域" data-testid="portrait-detail-layer" :disabled="!details.canEdit" :value="details.selected?.id ?? ''" @change="details.select(($event.target as HTMLSelectElement).value)">
        <option value="" disabled>选择已建区域</option>
        <option v-for="(layer, index) in details.layers" :key="layer.id" :value="layer.id">{{ portraitDetailLabel(layer) }} {{ index + 1 }}{{ layer.enabled ? '' : ' · 已停用' }}</option>
      </select>
    </label>
    <fieldset v-if="details.selected" :disabled="!details.canEdit">
      <legend>{{ portraitDetailLabel(details.selected) }} · 手动局部调整</legend>
      <p>{{ hint }}</p>
      <p v-if="empty" data-testid="portrait-detail-empty">当前范围为空：请在照片上手动涂选。调整参数不会自动生成范围。</p>
      <p v-if="!details.selected.enabled">此区域已停用；调整参数不会重新启用。可在下方蒙版设置中启用。</p>
      <label v-for="field in fields" :key="field.key" class="detail-field">
        <span>{{ field.label }}<output>{{ Number(portraitDetailValue(details.selected, field.key)).toFixed(2) }}</output></span>
        <input type="range" :aria-label="field.label" :data-testid="'portrait-detail-' + field.key" :min="field.min" :max="field.max" :step="field.step" :value="portraitDetailValue(details.selected, field.key)" @input="details.setValue(field.key, ($event.target as HTMLInputElement).valueAsNumber)" />
      </label>
      <label v-if="details.kind === 'blush' && details.selected.kind === 'LOCAL_TINT'" class="detail-select">腮红颜色
        <input type="color" aria-label="腮红颜色" data-testid="portrait-detail-color" :value="details.selected.params.color" @input="details.setColor(($event.target as HTMLInputElement).value)" />
      </label>
      <div class="detail-actions">
        <button type="button" data-testid="portrait-detail-edit-range" @click="details.editRange">编辑涂选范围</button>
        <button type="button" data-testid="portrait-detail-view" @click="details.view">查看细节效果</button>
        <button type="button" data-testid="portrait-detail-remove" @click="details.remove">删除当前细节区域</button>
      </div>
      <p>参数实时写入草稿。下方蒙版设置可调整笔径、擦除或移动范围，并撤销、重做；放大到100%检查边缘。</p>
    </fieldset>
  </section>
</template>
<style scoped>
.portrait-details { display: grid; gap: 10px; padding-bottom: 14px; border-bottom: 1px solid var(--border); }
.portrait-details header { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.portrait-details h3 { margin: 0; font-size: 13px; }
.portrait-details p, .portrait-details header span { margin: 0; color: var(--muted); font-size: 11px; line-height: 1.6; }
.detail-entries, .detail-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.detail-entries button { flex: 1 1 80px; }
.detail-entries button, .detail-actions button { font-size: 11px; padding: 8px 6px; }
.portrait-details fieldset { display: grid; gap: 10px; min-width: 0; margin: 0; padding: 10px 0 0; border: 0; }
.portrait-details legend { padding: 0; font-size: 12px; }
.detail-field { display: grid; gap: 5px; font-size: 12px; }
.detail-field span, .detail-select { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 12px; }
.detail-field input { width: 100%; accent-color: var(--accent); }
.detail-field output { color: var(--muted); font-variant-numeric: tabular-nums; }
.detail-select select { min-width: 0; flex: 1; max-width: 210px; }
.detail-select input { width: 42px; height: 28px; padding: 2px; }
</style>
