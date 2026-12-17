<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useEditor } from "../stores/editor";
import { useWorkspace } from "../stores/workspace";
import { summarizePortraitDetails } from "../domain/portrait-detail-summary";
const emit = defineEmits<{ adjust: [id: string] }>();
const editor = useEditor(), workspace = useWorkspace();
const summary = computed(() => summarizePortraitDetails(editor.active?.draft.localAdjustments ?? []));
const selectedId = ref("");
watch(() => [workspace.photoId, ...summary.value.entries.map(entry => entry.id)], (next, previous) => {
  if (next[0] !== previous?.[0] || !summary.value.entries.some(entry => entry.id === selectedId.value))
    selectedId.value = summary.value.entries[0]?.id ?? "";
}, { immediate: true });
const selected = computed(() => summary.value.entries.find(entry => entry.id === selectedId.value));
</script>
<template>
  <section v-if="summary.total" class="portrait-summary" aria-label="已保留的专业人像细节" data-testid="creative-portrait-summary">
    <span class="summary-copy">已保留 <strong>{{ summary.total }}</strong> 个专业人像细节图层</span>
    <label class="summary-choice">
      <span class="sr-only">待调整的专业人像细节</span>
      <select v-model="selectedId" aria-label="待调整的专业人像细节">
        <option v-for="(entry, index) in summary.entries" :key="entry.id" :value="entry.id">{{ entry.label }} {{ index + 1 }} · {{ entry.statusLabel }}</option>
      </select>
    </label>
    <button type="button" :disabled="!selected" @click="selected && emit('adjust', selected.id)">到专业模式调整</button>
  </section>
</template>
<style scoped>
.portrait-summary { display: flex; align-items: center; gap: 12px; min-height: 42px; padding: 6px 20px; border-bottom: 1px solid var(--border); color: var(--muted); font-size: 11px; }
.summary-copy { flex-shrink: 0; }
.summary-copy strong { color: var(--text); font-variant-numeric: tabular-nums; }
.summary-choice { min-width: 0; max-width: 300px; }
.summary-choice select { width: 100%; min-width: 0; padding: 5px 8px; font-size: 11px; }
.portrait-summary button { margin-left: auto; flex-shrink: 0; border: 0; background: transparent; color: var(--accent); font-size: 11px; padding: 7px 8px; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (max-width: 899px) { .portrait-summary { flex-wrap: wrap; gap: 6px 10px; padding: 6px 12px; } .summary-copy { flex-basis: 100%; } .summary-choice { flex: 1; } }
</style>
