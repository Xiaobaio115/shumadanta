<script setup lang="ts">
import { computed } from "vue";
import type { PolygonMask } from "../api/types";
import { clone } from "../domain/recipe";
const props = defineProps<{
  mask: PolygonMask; photoId: string; layerId: string;
  selected: number | null; disabled: boolean;
}>();
const emit = defineEmits<{
  select: [index: number | null];
  fill: [target: { photoId: string; layerId: string; index: number; mask: PolygonMask }];
}>();
const holes = computed(() => props.mask.version === 2 ? props.mask.holes : []);
const selectedValid = computed(() => props.selected !== null && Number.isInteger(props.selected) && props.selected >= 0 && props.selected < holes.value.length);
function choose(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  const index = value === "" ? null : Number(value);
  if (!props.disabled) emit("select", index !== null && Number.isInteger(index) && index >= 0 && index < holes.value.length ? index : null);
}
function fill() {
  if (props.disabled || !selectedValid.value || props.selected === null) return;
  emit("fill", { photoId: props.photoId, layerId: props.layerId, index: props.selected, mask: clone(props.mask) });
}
</script>

<template>
  <div class="polygon-hole-tools" data-testid="polygon-hole-tools" role="group" aria-label="修正内部孔洞">
    <label>内轮廓
      <select aria-label="选择要检查的内轮廓" data-testid="polygon-hole-picker" :value="selected ?? ''" :disabled="disabled" @change="choose">
        <option value="">选择后在照片上高亮</option>
        <option v-for="(_, index) in holes" :key="index" :value="index">内轮廓 {{ index + 1 }} / {{ holes.length }}</option>
      </select>
    </label>
    <button type="button" data-testid="polygon-hole-fill" :disabled="disabled || !selectedValid" @click="fill">{{ mask.inverted ? '移除此内轮廓' : '填补这个孔洞' }}</button>
    <span class="polygon-hole-help" role="status">{{ disabled ? '结束圈选修正后可检查孔洞' : selectedValid ? (mask.inverted ? '反选：移除后，高亮区域不再受蒙版影响；可撤销。' : '圆标定位、实线为边界；确认后填补，其他孔洞保留，可撤销。') : '先选择内轮廓，检查是否误选了主体高光。' }}</span>
  </div>
</template>

<style scoped>
.polygon-hole-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.polygon-hole-tools label { display: inline-flex; align-items: center; gap: 6px; }
.polygon-hole-tools select { max-width: 210px; }
.polygon-hole-help { color: var(--muted); font-size: 11px; line-height: 1.5; }
</style>
