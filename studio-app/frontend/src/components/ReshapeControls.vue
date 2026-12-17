<script setup lang="ts">
import { onBeforeUnmount } from "vue";
import { useEditor } from "../stores/editor";
import { useReshape } from "../stores/reshape";
const editor = useEditor(), reshape = useReshape();
const fields = [{ key: "radius", label: "液化范围", min: 2, max: 50 }, { key: "strength", label: "液化强度", min: 0, max: 100 }] as const;
function parameter(key: "radius" | "strength", event: Event) {
  const input = event.target as HTMLInputElement;
  reshape.parameter(key, input.valueAsNumber / 100);
  input.value = String(percent(reshape[key]));
}
function enabled(event: Event) {
  const input = event.target as HTMLInputElement;
  reshape.enabled(input.checked);
  input.checked = reshape.selected?.enabled ?? false;
}
const percent = (n: number) => +(n * 100).toFixed(4);
onBeforeUnmount(() => reshape.finish());
</script>
<template>
  <section class="reshape-controls" aria-label="手动液化">
    <h3>手动液化</h3>
    <p class="mask-hint">拖动照片局部调整形状；不自动识别人脸</p>
    <button v-if="!reshape.editing" :disabled="!editor.canEdit || !editor.active?.originalUrl" @click="reshape.start">开始手动液化</button>
    <p v-else class="mask-hint">在完整原构图上拖动；选中点可重画，或拖动终点调整。</p>
    <fieldset class="reshape-fields" :disabled="!editor.canEdit">
      <label v-for="field in fields" :key="field.key" class="reshape-parameter">
        <span>{{ field.label }}</span><output>{{ percent(reshape[field.key]) }}%</output>
        <input type="range" :aria-label="field.label" :min="field.min" :max="field.max" step="1" :value="percent(reshape[field.key])" @input="parameter(field.key, $event)" />
        <input type="number" :aria-label="field.label + '数值'" :min="field.min" :max="field.max" step="1" :value="percent(reshape[field.key])" @input="parameter(field.key, $event)" />
      </label>
      <p v-if="reshape.strength === 0" class="mask-hint" data-testid="reshape-zero-hint">强度为0%，仅记录控制点；调高强度后才改变照片。</p>
      <p class="mask-hint">箭头表示记录的推移距离；强度决定实际位移，范围圈跟随实际终点。</p>
      <div class="reshape-actions"><button :disabled="reshape.points.length >= 16" @click="reshape.add">添加液化点</button><button :disabled="!reshape.points.length" @click="reshape.clear">清空液化点</button></div>
      <div class="reshape-list" aria-label="液化点列表">
        <button v-for="(point, index) in reshape.points" :key="point.id" :aria-label="'选择液化点 ' + (index + 1)" :aria-pressed="reshape.selectedId === point.id" @click="reshape.select(point.id)"><span>液化点 {{ index + 1 }}</span><small>{{ point.enabled ? percent(point.strength) + '%' : '已停用' }}</small></button>
      </div>
      <div v-if="reshape.selected" class="reshape-actions"><label><input type="checkbox" :checked="reshape.selected.enabled" aria-label="启用当前液化点" @change="enabled" />启用当前液化点</label><button @click="reshape.remove">删除液化点</button></div>
      <p class="mask-hint">{{ reshape.points.length }}/16 个控制点</p>
    </fieldset>
    <p v-if="reshape.message" role="status" class="mask-hint">{{ reshape.message }}</p>
  </section>
</template>
