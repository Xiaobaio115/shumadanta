<script setup lang="ts">
import { computed } from "vue";
import type { ProtectedFeature } from "../api/types";
import { featureLabels } from "../domain/face-protection";
import { useMasks } from "../stores/masks";
const masks = useMasks();
const mask = computed(() => masks.selected?.mask.kind === "PROTECTED_RADIAL" ? masks.selected.mask : null);
const fields = [
  { key: "x", label: "中心X", min: 0, max: 100, factor: 100 },
  { key: "y", label: "中心Y", min: 0, max: 100, factor: 100 },
  { key: "rx", label: "横向半径", min: 1, max: 100, factor: 100 },
  { key: "ry", label: "纵向半径", min: 1, max: 100, factor: 100 },
  { key: "angle", label: "角度", min: -180, max: 180, factor: 1 },
] as const;
function protection(e: Event) {
  masks.change(l => { if (l.mask.kind === "PROTECTED_RADIAL") l.mask.protection = (e.target as HTMLInputElement).valueAsNumber / 100; });
}
function feature(id: ProtectedFeature["id"], key: typeof fields[number]["key"], value: number) {
  masks.change(l => { if (l.mask.kind === "PROTECTED_RADIAL") { const f = l.mask.features.find(f => f.id === id); if (f) f[key] = value; } });
}
function enabled(id: ProtectedFeature["id"], event: Event) {
  masks.change(l => { if (l.mask.kind === "PROTECTED_RADIAL") { const f = l.mask.features.find(f => f.id === id); if (f) f.enabled = (event.target as HTMLInputElement).checked; } });
}
</script>
<template>
  <section v-if="mask" class="face-protection-controls" aria-label="五官保护">
    <h3>五官保护</h3>
    <p class="mask-hint">虚线孔内减少柔肤，拖动 + 可移动保护点。依据五点估算，请检查眼眉和嘴唇。</p>
    <label class="mask-field"><span>保护强度 <small>%</small></span><input type="number" aria-label="五官保护强度数值" min="0" max="100" :value="mask.protection * 100" @input="protection" /></label>
    <input type="range" aria-label="五官保护强度" min="0" max="100" :value="mask.protection * 100" @input="protection" />
    <details v-for="f in mask.features" :key="f.id" class="mask-coordinates">
      <summary>{{ featureLabels[f.id] }}保护范围</summary>
      <label><input type="checkbox" :aria-label="'保护' + featureLabels[f.id]" :checked="f.enabled" @change="enabled(f.id, $event)" />启用保护</label>
      <div class="mask-coordinate-grid">
        <label v-for="field in fields" :key="field.key">{{ field.label }}{{ field.factor === 100 ? ' %' : ' °' }}<input type="number" :aria-label="featureLabels[f.id] + '保护' + field.label" :min="field.min" :max="field.max" step="0.1" :value="Math.round(f[field.key] * field.factor * 100) / 100" @input="feature(f.id, field.key, ($event.target as HTMLInputElement).valueAsNumber / field.factor)" /></label>
      </div>
    </details>
  </section>
</template>
