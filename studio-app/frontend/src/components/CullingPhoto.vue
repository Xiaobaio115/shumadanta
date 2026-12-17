<script setup lang="ts">
import { ref, watch } from "vue";
import type { CullingDecision, CullingItem } from "../api/culling";
import { artifactUrl } from "../api/client";
import {
  cullingFailure,
  cullingStage,
  decisionLabels,
} from "../domain/culling";
import { stateLabel } from "../stores/tasks";
import Icon from "./Icon.vue";
const props = defineProps<{
  item: CullingItem;
  selected: boolean;
  recommended?: boolean;
  disabled?: boolean;
  decisionsDisabled?: boolean;
}>();
const emit = defineEmits<{
  inspect: [];
  compare: [];
  decide: [decision: CullingDecision];
  retry: [];
  cancel: [];
}>();
const broken = ref(false);
watch(
  () => props.item.thumbnailArtifactId,
  () => {
    broken.value = false;
  },
);
const decisions: CullingDecision[] = ["KEEP", "SKIP", "UNREVIEWED"];
</script>
<template>
  <article
    :data-testid="'culling-photo-' + item.photoId"
    class="culling-photo"
    :class="{
      selected,
      kept: item.decision === 'KEEP',
      skipped: item.decision === 'SKIP',
    }"
    tabindex="0"
    :aria-label="item.displayName + '，' + decisionLabels[item.decision]"
    @focusin="emit('inspect')"
    @click="emit('inspect')"
    @keydown.enter.self.prevent="emit('compare')"
  >
    <button
      class="culling-image"
      :aria-label="'查看原始代理 ' + item.displayName"
      @click="emit('compare')"
    >
      <img
        v-if="item.thumbnailArtifactId && !broken"
        :src="artifactUrl(item.thumbnailArtifactId)"
        :alt="item.displayName"
        draggable="false"
        @error="broken = true"
      />
      <span v-else class="culling-image-missing"
        ><Icon name="Image" :size="26" />{{
          broken ? "缩略图读取失败 · 点击查看代理" : "暂无缩略图 · 点击查看代理"
        }}</span
      >
      <span v-if="recommended" class="culling-recommendation">组内推荐</span>
      <span v-if="item.decision !== 'UNREVIEWED'" class="culling-mark">{{
        decisionLabels[item.decision]
      }}</span>
    </button>
    <div class="culling-caption">
      <strong :title="item.displayName">{{ item.displayName }}</strong
      ><span v-if="item.analysis"
        >{{ item.analysis.score.toFixed(1) }}<small> 参考</small></span
      >
    </div>
    <div
      class="culling-decisions"
      role="group"
      :aria-label="item.displayName + ' 的选片决定'"
    >
      <button
        v-for="decision in decisions"
        :key="decision"
        :disabled="disabled || decisionsDisabled"
        :aria-pressed="item.decision === decision"
        @click="emit('decide', decision)"
      >
        {{ decisionLabels[decision] }}
      </button>
    </div>
    <div
      v-if="!['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(item.jobState)"
      class="culling-item-progress"
    >
      <progress
        :value="item.progress"
        max="1"
        :aria-label="item.displayName + ' 分析进度'"
      />
      <small
        >{{ stateLabel[item.jobState] }} ·
        {{ Math.round(item.progress * 100) }}%<span
          v-if="item.stage"
          :title="item.stage"
        >
          · {{ cullingStage(item.stage) }}</span
        ></small
      >
      <button
        :disabled="disabled || item.jobState === 'CANCEL_REQUESTED'"
        @click="emit('cancel')"
      >
        取消
      </button>
    </div>
    <div v-else-if="item.jobState !== 'SUCCEEDED'" class="culling-item-error">
      <span :title="item.errorCode ?? undefined">{{
        item.jobState === "FAILED"
          ? cullingFailure(item.errorCode)
          : "已取消，可重试此照片"
      }}</span>
      <button :disabled="disabled" @click="emit('retry')">
        <Icon name="RefreshCw" :size="12" />重试
      </button>
    </div>
  </article>
</template>
<style scoped>
.culling-photo {
  min-width: 0;
  border-radius: 4px;
  padding: 5px;
  outline: 1px solid transparent;
  transition: outline-color 0.14s;
}
.culling-photo.selected {
  outline-color: var(--accent);
}
.culling-photo:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.culling-image {
  display: flex;
  width: 100%;
  position: relative;
  padding: 0;
  border: 0;
  border-radius: 2px;
  aspect-ratio: 4 / 3;
  overflow: hidden;
  background: var(--canvas, #202222);
}
.culling-image:hover:not(:disabled) {
  background: var(--canvas, #202222);
}
.culling-image img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.culling-image-missing {
  white-space: normal;
  padding: 12px;
  display: grid;
  justify-items: center;
  gap: 12px;
  color: var(--muted);
  font-size: 11px;
}
.culling-recommendation,
.culling-mark {
  position: absolute;
  font-size: 10px;
  padding: 4px 7px;
  background: #171918e6;
  color: #fff;
}
.culling-recommendation {
  top: 8px;
  left: 8px;
}
.culling-mark {
  bottom: 8px;
  right: 8px;
  border-left: 2px solid var(--accent);
}
.culling-caption {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 9px 0 7px;
  font-size: 11px;
}
.culling-caption strong {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.culling-caption > span {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}
.culling-caption small {
  color: var(--muted);
  font-size: 10px;
}
.culling-decisions {
  display: flex;
  gap: 3px;
}
.culling-decisions button {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  min-height: 30px;
  padding: 4px 6px;
  background: transparent;
  border-color: transparent;
}
.culling-decisions button[aria-pressed="true"] {
  color: var(--accent);
  border-color: var(--border-strong);
  background: var(--hover);
}
.culling-item-progress {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 4px;
  margin-top: 8px;
}
.culling-item-progress progress {
  grid-column: 1 / -1;
  width: 100%;
  accent-color: var(--accent);
  height: 4px;
}
.culling-item-progress small {
  overflow-wrap: anywhere;
  color: var(--muted);
}
.culling-item-progress button,
.culling-item-error button {
  font-size: 11px;
  padding: 3px 7px;
  min-height: 28px;
}
.culling-item-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  margin-top: 8px;
  color: var(--muted);
}
.culling-item-error span {
  overflow-wrap: anywhere;
}
@media (prefers-reduced-motion: reduce) {
  .culling-photo {
    transition: none;
  }
}
</style>
