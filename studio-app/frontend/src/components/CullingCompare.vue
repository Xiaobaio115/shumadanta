<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { CullingItem } from "../api/culling";
import { artifactUrl } from "../api/client";
import Modal from "./Modal.vue";
import Icon from "./Icon.vue";
import CullingFaceReview from "./CullingFaceReview.vue";
import { useCullingFaces } from "../composables/useCullingFaces";
import { useWorkspace } from "../stores/workspace";
const faceReview = useCullingFaces(),
  workspace = useWorkspace();
const props = defineProps<{
  items: CullingItem[];
  photoId: string;
  peerId?: string;
}>();
const emit = defineEmits<{ close: [] }>();
const leftId = ref(props.photoId),
  rightId = ref(props.peerId ?? ""),
  zoom = ref(false);
const broken = ref<Record<string, boolean>>({}),
  reload = ref(0);
const panes = computed(() =>
  [
    props.items.find((item) => item.photoId === leftId.value),
    props.items.find((item) => item.photoId === rightId.value),
  ].filter((item): item is CullingItem => !!item),
);
watch([leftId, rightId], () => {
  zoom.value = false;
  if (leftId.value === rightId.value) rightId.value = "";
});
watch(panes, (items) => {
  if (
    faceReview.busyId.value &&
    !items.some((item) => item.photoId === faceReview.busyId.value)
  )
    faceReview.stop();
});
function retry(id: string) {
  delete broken.value[id];
  reload.value++;
}
</script>
<template>
  <Modal
    title="原始代理比对"
    aria-label="原始代理比对"
    class="culling-compare-dialog"
    @close="emit('close')"
  >
    <div class="compare-toolbar">
      <label
        >当前照片<select v-model="leftId" aria-label="比对当前照片">
          <option
            v-for="item in items"
            :key="item.photoId"
            :value="item.photoId"
          >
            {{ item.displayName }}
          </option>
        </select></label
      >
      <label
        >并排比对<select v-model="rightId" aria-label="比对参考照片">
          <option value="">单张查看</option>
          <option
            v-for="item in items.filter((value) => value.photoId !== leftId)"
            :key="item.photoId"
            :value="item.photoId"
          >
            {{ item.displayName }}
          </option>
        </select></label
      >
      <button :aria-pressed="zoom" @click="zoom = !zoom">
        <Icon :name="zoom ? 'Minimize' : 'ZoomIn'" :size="15" />{{
          zoom ? "适应画布" : "放大代理"
        }}
      </button>
    </div>
    <p class="compare-note">
      原始照片代理 · 不含编辑调色；放大仅查看代理细节，不代表原图像素。
    </p>
    <div class="compare-panes" :class="{ pair: panes.length === 2 }">
      <figure v-for="item in panes" :key="item.photoId">
        <div
          class="compare-image-scroll"
          :class="{ zoom }"
          tabindex="0"
          :aria-label="item.displayName + ' 原始代理画布'"
        >
          <img
            v-if="item.previewArtifactId && !broken[item.photoId]"
            :src="artifactUrl(item.previewArtifactId) + '?reload=' + reload"
            :alt="item.displayName + ' 原始代理'"
            @error="broken[item.photoId] = true"
          />
          <div v-else class="compare-missing">
            <Icon name="Image" :size="32" />
            <p>
              {{
                item.previewArtifactId
                  ? "原始代理读取失败"
                  : "此照片尚无原始代理"
              }}
            </p>
            <button v-if="item.previewArtifactId" @click="retry(item.photoId)">
              重新加载图像
            </button>
          </div>
        </div>
        <figcaption>
          {{ item.displayName
          }}<span v-if="item.analysis"
            >清晰度 {{ item.analysis.sharpness.toFixed(1) }} · 暗部
            {{ (item.analysis.darkFraction * 100).toFixed(1) }}% · 高光
            {{ (item.analysis.brightFraction * 100).toFixed(1) }}%</span
          >
        </figcaption>
        <CullingFaceReview
          :item="item"
          :state="faceReview.state(item)"
          :busy="!!faceReview.busyId.value"
          :easy="workspace.mode === 'creative'"
          @inspect="faceReview.inspect(item)"
          @stop="faceReview.stop"
        />
      </figure>
    </div>
  </Modal>
</template>
<style scoped>
.dialog.culling-compare-dialog {
  width: 1360px;
  height: min(880px, calc(100dvh - 40px));
  max-width: calc(100vw - 28px);
  overflow: hidden;
}
.culling-compare-dialog[open] {
  display: flex;
  flex-direction: column;
}
.compare-toolbar {
  display: flex;
  gap: 14px;
  align-items: end;
  padding: 12px 20px;
  flex-wrap: wrap;
}
.compare-toolbar label {
  display: grid;
  gap: 5px;
  font-size: 11px;
  color: var(--muted);
  flex: 1;
  min-width: 160px;
}
.compare-toolbar select {
  width: 100%;
  color: var(--text);
}
.compare-note {
  padding: 0 20px 12px;
  color: var(--muted);
  font-size: 11px;
}
.compare-panes {
  display: grid;
  min-height: 0;
  flex: 1;
  gap: 1px;
  background: var(--border);
}
.compare-panes.pair {
  grid-template-columns: 1fr 1fr;
}
figure {
  margin: 0;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface);
}
.compare-image-scroll {
  overflow: auto;
  flex: 1;
  min-height: 0;
  background: var(--canvas, #202222);
}
.compare-image-scroll img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  transition:
    width 0.15s,
    height 0.15s;
}
.compare-image-scroll.zoom img {
  width: 200%;
  height: 200%;
  max-width: none;
}
.compare-missing {
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: center;
  justify-content: center;
  color: var(--muted);
}
figcaption {
  padding: 10px 16px;
  font-size: 11px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  overflow-wrap: anywhere;
}
figcaption span {
  color: var(--muted);
}
@media (max-width: 650px) {
  .compare-panes.pair {
    grid-template-columns: 1fr;
    grid-template-rows: 1fr 1fr;
  }
  .compare-toolbar {
    gap: 8px;
    padding: 10px;
  }
  .compare-toolbar label {
    min-width: 110px;
  }
  .compare-note {
    padding: 0 10px 10px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .compare-image-scroll img {
    transition: none;
  }
}
</style>
