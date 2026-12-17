<script setup lang="ts">
import { computed, ref } from "vue";
import { useTasks, stateLabel, isTerminal } from "../stores/tasks";
import { useWorkspace } from "../stores/workspace";
import ExportBatchPanel from "./ExportBatchPanel.vue";
import { jobFailureReason } from "../domain/export-batches";
import { cullingFailure, cullingStage } from "../domain/culling";
import { artifactUrl } from "../api/client";
import Modal from "./Modal.vue";
import Icon from "./Icon.vue";
const emit = defineEmits<{ close: [] }>();
const tasks = useTasks(),
  ws = useWorkspace(),
  pending = ref(""),
  actionError = ref("");
const batches = computed(() =>
  Object.values(tasks.batches).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  ),
);
const unloaded = computed(() =>
  tasks.batchIds.filter((id) => !tasks.batches[id]),
);
const refreshing = ref(false);
async function refresh() {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    await Promise.allSettled([tasks.poll(true), ws.checkHealth()]);
  } finally {
    refreshing.value = false;
  }
}
const jobs = computed(() =>
  Object.values(tasks.jobs)
    .filter(
      (job) =>
        job.type !== "EXPORT" ||
        (!tasks.batchIds.includes(String(job.request.batchId ?? "")) &&
          !batches.value.some((batch) =>
            batch.items.some((item) => item.jobId === job.id),
          )),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
);
const typeLabel = {
  INGEST: "照片导入",
  PREVIEW: "图像预览",
  EXPORT: "照片导出",
  ANALYZE: "辅助选片",
};
async function action(id: string, retry = false) {
  pending.value = id;
  actionError.value = "";
  try {
    if (retry) await tasks.retry(id);
    else await tasks.cancel(id);
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : String(e);
  } finally {
    pending.value = "";
  }
}
</script>
<template>
  <Modal title="任务中心" wide @close="emit('close')"
    ><div class="dialog-body task-list">
      <p v-if="ws.engineState === 'unknown'" class="info-line" role="status">
        暂时无法确认本机服务连接，请刷新状态；已提交任务的实际进度需连接恢复后确认。
      </p>
      <p v-else-if="ws.engineState === 'offline'" class="info-line" role="status">
        图像引擎离线，等待中的任务会在引擎连接后执行。
      </p>
      <p v-if="actionError" class="inline-error" role="alert">
        {{ actionError }}
      </p>
      <p v-if="tasks.pollError" class="inline-error">{{ tasks.pollError }}</p>
      <div class="task-section-heading">
        <h3>
          导出批次 <span>{{ batches.length }}</span>
        </h3>
        <button :disabled="refreshing" @click="refresh">
          <Icon name="RefreshCw" :class="{ spin: refreshing }" :size="14" />{{
            refreshing ? "正在刷新…" : "刷新状态"
          }}
        </button>
      </div>
      <p v-for="id in unloaded" :key="id" class="muted" role="status">
        {{ tasks.batchErrors[id] ?? "正在恢复已跟踪的导出批次…" }}
      </p>
      <ExportBatchPanel
        v-for="batch in batches"
        :key="batch.id"
        :batch="batch"
      />
      <p
        v-if="!jobs.length && !batches.length && !unloaded.length"
        class="empty-note"
      >
        暂无任务。导入、预览、辅助选片和导出进度会显示在这里。
      </p>
      <h3 v-if="jobs.length" class="task-other-heading">
        导入、预览与选片任务<span
          v-if="jobs.some((job) => job.type === 'EXPORT')"
          >及其他导出</span
        >
      </h3>
      <article v-for="job in jobs" :key="job.id" class="task-row">
        <div class="task-top">
          <strong>{{ typeLabel[job.type] }}</strong
          ><span :class="{ 'text-error': job.state === 'FAILED' }">{{
            stateLabel[job.state]
          }}</span>
        </div>
        <p>
          {{ ws.photoCache[job.photoId]?.displayName ?? job.photoId
          }}<small v-if="job.revisionId">
            · 版本 {{ job.revisionId.slice(0, 8) }}</small
          >
        </p>
        <progress
          v-if="!isTerminal(job)"
          :value="job.progress ?? 0"
          max="1"
          :aria-label="`${typeLabel[job.type]}进度`"
        /><small
          v-if="job.stage && !isTerminal(job)"
          :title="job.type === 'ANALYZE' ? job.stage : undefined"
          >{{
            job.type === "ANALYZE" ? cullingStage(job.stage) : job.stage
          }}</small
        >
        <p
          v-if="job.state === 'FAILED'"
          class="inline-error"
          :title="job.type === 'ANALYZE' ? job.errorCode : undefined"
        >
          {{
            job.type === "ANALYZE"
              ? cullingFailure(job.errorCode ?? null)
              : jobFailureReason(job)
          }}
        </p>
        <div class="task-actions">
          <button
            v-if="!isTerminal(job)"
            :disabled="pending === job.id || job.state === 'CANCEL_REQUESTED'"
            @click="action(job.id)"
          >
            取消任务</button
          ><button
            v-if="job.state === 'FAILED' || job.state === 'CANCELLED'"
            :disabled="pending === job.id"
            @click="action(job.id, true)"
          >
            <Icon name="RefreshCw" />重试</button
          ><a
            v-for="artifact in job.artifacts.filter((a) => a.role === 'EXPORT')"
            :key="artifact.id"
            class="button primary"
            :href="artifactUrl(artifact.id)"
            download
            ><Icon name="Download" />下载
            {{ artifact.mime === "image/png" ? "PNG" : "JPEG" }}</a
          >
        </div>
      </article>
    </div></Modal
  >
</template>

<style scoped>
.task-section-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.task-section-heading h3,
.task-other-heading {
  font-size: 12px;
  font-weight: 600;
  margin: 0;
}
.task-section-heading h3 span {
  color: var(--muted);
  margin-left: 6px;
  font-variant-numeric: tabular-nums;
}
.task-section-heading button {
  font-size: 11px;
}
.task-list {
  gap: 16px;
}
</style>
