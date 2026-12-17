<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useWorkspace } from "../stores/workspace";
import { useUi } from "../stores/ui";
import { useBatchColor } from "../stores/batch-color";
import BatchColorDialog from "./BatchColorDialog.vue";
import ThumbnailCell from "./ThumbnailCell.vue";
import { navigateThumbnails } from "../domain/photo-navigation";
import Icon from "./Icon.vue";
import BatchBeautyDialog from "./BatchBeautyDialog.vue";
import { useBatchBeauty } from "../stores/batch-beauty";
const props = defineProps<{ compact?: boolean }>();
const emit = defineEmits<{
  activate: [id: string, event: MouseEvent | KeyboardEvent];
  export: [];
}>();
const ws = useWorkspace(),
  ui = useUi(),
  batchColor = useBatchColor(),
  showBatchColor = ref(false),
  chosenHeight = ref<number>(),
  batchBeauty = useBatchBeauty(),
  showBatchBeauty = ref(false);
const height = computed(() => chosenHeight.value ?? (props.compact ? 40 : 104));
// Reflow changes presentation only; photo selection and the shared draft stay intact.
watch(() => props.compact, () => { chosenHeight.value = undefined; });
function cycleHeight() {
  chosenHeight.value = height.value === 104 ? 160 : height.value === 160 ? 40 : 104;
}
function keys(event: KeyboardEvent) {
  navigateThumbnails(event, ws.photos, (id, source) => emit("activate", id, source));
}

</script>
<template>
  <section
    class="filmstrip"
    data-workspace-region="filmstrip"
    tabindex="-1"
    :class="{ collapsed: height === 40, tall: height === 160 }"
    :style="{ height: `${height}px` }"
    aria-label="照片胶片栏"
    @keydown="keys"
  >
    <div class="filmstrip-info">
      <button
        class="quiet"
        title="切换胶片栏高度"
        :aria-expanded="height !== 40"
        @click="cycleHeight"
      >
        <Icon name="LayoutGrid" :size="15" /><span>当前选集</span></button
      ><small
        >已选 {{ ws.selection.length }} / {{ ws.photos.length
        }}<span
          v-if="ws.selection.some((id) => !ws.photos.some((p) => p.id === id))"
        >
          · 含筛选外照片</span
        ></small
      ><button
        class="text-tool"
        @click="ws.selection = ws.photos.map((p) => p.id)"
      >
        全选</button
      ><button
        class="text-tool"
        :disabled="!ws.selection.length"
        @click="ws.selection = []"
      >
        清空
      </button>
    </div>
    <div v-if="height !== 40" class="filmstrip-images">
      <ThumbnailCell
        v-for="photo in ws.photos"
        :key="photo.id"
        :photo="photo"
        compact
        @activate="emit('activate', photo.id, $event)"
      /><span v-if="!ws.photos.length" class="muted">当前工作集为空</span>
    </div>
    <div class="filmstrip-actions">
      <button v-if="ws.mode === 'studio'" class="quiet" aria-label="批量人像" data-testid="open-batch-beauty" :disabled="!ws.projectId" @click="showBatchBeauty = true"><Icon name="Sparkles" :size="15" /><span>{{ batchBeauty.running ? '人像批次处理中' : '批量人像' }}</span></button>
      <button v-if="ws.mode === 'studio'" class="quiet" aria-label="批量调色" data-testid="open-batch-color" :disabled="!ws.projectId" @click="showBatchColor = true"><Icon name="SlidersHorizontal" :size="15" /><span>{{ batchColor.running ? '调色批次处理中' : '批量调色' }}</span></button
      ><button
        class="quiet"
        aria-label="批量导出"
        :disabled="!ws.selection.length || ws.selection.length > 20"
        @click="emit('export')"
      >
        <Icon name="Download" :size="15" /><span>批量导出</span>
      </button>
    </div>
  </section>
  <BatchColorDialog v-if="showBatchColor && ws.mode === 'studio'" @close="showBatchColor = false" @inspect="(id, event) => emit('activate', id, event)" />
  <BatchBeautyDialog v-if="showBatchBeauty && ws.mode === 'studio'" @close="showBatchBeauty = false" @inspect="(id, event) => emit('activate', id, event)" />
</template>
