<script setup lang="ts">
import { computed, onScopeDispose, ref } from "vue";
import type { ExportBatch } from "../api/types";
import { artifactUrl } from "../api/client";
import { requestBatchDownload } from "../api/export-download";
import {
  summarizeBatch,
  jobFailureReason,
  batchDownloadError,
} from "../domain/export-batches";
import { useTasks, stateLabel, isTerminal } from "../stores/tasks";
import { useWorkspace } from "../stores/workspace";
import Icon from "./Icon.vue";
const props = defineProps<{ batch: ExportBatch }>();
const tasks = useTasks(),
  ws = useWorkspace();
const summary = computed(() => summarizeBatch(props.batch, tasks.jobs));
const downloading = ref(false),
  downloadError = ref(""),
  notice = ref("");
const itemErrors = ref<Record<string, string>>({});
let disposed = false;
onScopeDispose(() => {
  disposed = true;
});
const date = computed(() => {
  const value = new Date(props.batch.createdAt);
  return Number.isNaN(value.getTime())
    ? ""
    : new Intl.DateTimeFormat("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }).format(value);
});
const unavailable = computed(() => {
  if (tasks.batchBusy(props.batch.id)) return "正在更新此批次的任务，请稍候。";
  if (tasks.batchErrors[props.batch.id])
    return "请先刷新批次状态，再下载 ZIP。";
  if (summary.value.processing) return "全部照片处理结束后，可下载 ZIP。";
  if (!summary.value.canDownload)
    return "暂无成功导出文件，可重试失败或已取消的照片。";
  return "";
});
function photoName(item: ExportBatch["items"][number]) {
  return (
    ws.photoCache[item.photoId]?.displayName ??
    tasks.photoNames[item.photoId] ??
    item.outputName
  );
}
async function action(item: ExportBatch["items"][number], retry = false) {
  delete itemErrors.value[item.id];
  notice.value = "";
  try {
    if (retry) await tasks.retry(item.jobId);
    else await tasks.cancel(item.jobId);
  } catch (cause) {
    itemErrors.value[item.id] =
      cause instanceof Error ? cause.message : "操作失败，请重试。";
  }
}
async function download() {
  if (downloading.value || unavailable.value) return;
  const id = props.batch.id;
  downloading.value = true;
  downloadError.value = "";
  notice.value = "";
  try {
    const latest = await tasks.refreshBatch(id);
    if (disposed || props.batch.id !== id) return;
    // A superseding refresh/action invalidates this response. Never initiate
    // a download using the older cached snapshot in that case.
    if (!latest || tasks.batchBusy(id)) {
      downloadError.value = "批次状态正在变化，请稍后重试下载。";
      return;
    }
    const checked = summarizeBatch(latest);
    if (!checked.canDownload) {
      downloadError.value = batchDownloadError({
        code: checked.processing ? "BATCH_NOT_READY" : "NO_SUCCESSFUL_EXPORTS",
      });
      return;
    }
    requestBatchDownload(id);
    notice.value = "已请求浏览器下载，请在下载列表确认结果。";
  } catch (cause) {
    if (!disposed) downloadError.value = batchDownloadError(cause);
  } finally {
    if (!disposed) downloading.value = false;
  }
}
</script>
<template>
  <section
    class="export-batch"
    :data-batch-id="batch.id"
    :aria-label="'导出批次 ' + batch.id"
  >
    <header class="batch-heading">
      <div>
        <h3>
          {{ batch.options.format }} 导出 <span>· {{ summary.total }} 张</span>
        </h3>
        <time :datetime="batch.createdAt">{{ date }}</time>
      </div>
      <span class="batch-completion"
        >{{ summary.processing ? "处理中" : "已结束" }} ·
        {{ summary.finished }}/{{ summary.total }}</span
      >
    </header>
    <div class="batch-progress">
      <progress
        :value="summary.percent"
        max="100"
        aria-label="导出批次进度"
      /><span>{{ summary.percent }}%</span>
    </div>
    <dl class="batch-counts" aria-label="批次结果计数">
      <div>
        <dt>成功</dt>
        <dd>{{ summary.succeeded }}</dd>
      </div>
      <div :class="{ 'text-error': summary.failed }">
        <dt>失败</dt>
        <dd>{{ summary.failed }}</dd>
      </div>
      <div>
        <dt>取消</dt>
        <dd>{{ summary.cancelled }}</dd>
      </div>
      <div>
        <dt>处理中</dt>
        <dd>{{ summary.processing }}</dd>
      </div>
    </dl>
    <p v-if="tasks.batchErrors[batch.id]" class="inline-error" role="alert">
      {{ tasks.batchErrors[batch.id] }}
    </p>
    <details class="batch-details" open>
      <summary>照片明细 · {{ summary.total }}</summary>
      <ul>
        <li
          v-for="item in batch.items"
          :key="item.id"
          class="batch-item"
          :aria-label="'照片 ' + photoName(item)"
        >
          <div class="batch-item-heading">
            <strong :title="photoName(item)">{{ photoName(item) }}</strong
            ><span :class="{ 'text-error': item.state === 'FAILED' }">{{
              stateLabel[item.state]
            }}</span>
          </div>
          <p class="batch-output" :title="item.outputName">
            {{ item.outputName }}
          </p>
          <p v-if="item.state === 'FAILED'" class="inline-error">
            {{ jobFailureReason(tasks.jobs[item.jobId]) }}
          </p>
          <p v-else-if="item.state === 'CANCELLED'" class="muted">
            已取消，可重试此照片。
          </p>
          <p
            v-else-if="
              item.state === 'SUCCEEDED' &&
              !item.artifacts.some((a) => a.role === 'EXPORT')
            "
            class="inline-error"
          >
            任务已结束，但未返回可下载的文件。
          </p>
          <p v-if="itemErrors[item.id]" class="inline-error" role="alert">
            {{ itemErrors[item.id] }}
          </p>
          <div class="task-actions">
            <button
              v-if="!isTerminal(item)"
              :disabled="
                downloading ||
                tasks.pendingActions.includes(item.jobId) ||
                item.state === 'CANCEL_REQUESTED'
              "
              @click="action(item)"
            >
              取消任务
            </button>
            <button
              v-if="item.state === 'FAILED' || item.state === 'CANCELLED'"
              :disabled="
                downloading || tasks.pendingActions.includes(item.jobId)
              "
              @click="action(item, true)"
            >
              <Icon name="RefreshCw" :size="14" />重试
            </button>
            <template v-if="item.state === 'SUCCEEDED'">
              <a
                v-for="artifact in item.artifacts.filter(
                  (a) => a.role === 'EXPORT',
                )"
                :key="artifact.id"
                class="button"
                :href="artifactUrl(artifact.id)"
                download
                ><Icon name="Download" :size="14" />下载
                {{ artifact.mime === "image/png" ? "PNG" : "JPEG" }}</a
              >
            </template>
          </div>
        </li>
      </ul>
    </details>
    <footer class="batch-footer">
      <p v-if="unavailable" class="muted">{{ unavailable }}</p>
      <p v-else-if="summary.failed || summary.cancelled" class="muted">
        仅打包
        {{ summary.downloadable }}
        张成功照片；失败和取消项不包含图片，清单中保留结果。
      </p>
      <p v-else class="muted">
        打包 {{ summary.downloadable }} 张成功照片及导出清单。
      </p>
      <button
        class="primary"
        aria-label="一键下载 ZIP"
        :aria-busy="downloading"
        :disabled="!!unavailable || downloading"
        @click="download"
      >
        <Icon
          :name="downloading ? 'LoaderCircle' : 'Download'"
          :class="{ spin: downloading }"
          :size="15"
        />{{ downloading ? "正在检查批次…" : "一键下载 ZIP" }}
      </button>
      <p v-if="downloadError" class="inline-error" role="alert">
        {{ downloadError }}
      </p>
      <p v-if="notice" class="muted" role="status">{{ notice }}</p>
    </footer>
  </section>
</template>
<style scoped>
.export-batch {
  min-width: 0;
  padding: 0 0 20px;
  border-bottom: 1px solid var(--border);
}
.batch-heading,
.batch-item-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.batch-heading h3 {
  font-size: 13px;
  font-weight: 600;
  margin: 0 0 5px;
}
.batch-heading h3 span,
time,
.batch-completion {
  color: var(--muted);
  font-size: 11px;
  font-weight: 400;
}
.batch-completion {
  flex-shrink: 0;
}
.batch-progress {
  display: flex;
  gap: 10px;
  align-items: center;
  margin: 12px 0 9px;
}
.batch-progress progress {
  width: 100%;
  flex: 1;
  min-width: 0;
}
.batch-progress > span {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  min-width: 30px;
  text-align: right;
}
.batch-counts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 24px;
  margin: 0 0 14px;
  font-size: 11px;
}
.batch-counts > div {
  display: flex;
  gap: 7px;
}
.batch-counts dt {
  color: var(--muted);
}
.batch-counts dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
.batch-details summary {
  cursor: pointer;
  font-size: 11px;
  padding: 8px 0;
  color: var(--muted);
}
.batch-details ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
.batch-item {
  padding: 10px 0;
  border-top: 1px solid var(--border);
}
.batch-item-heading strong {
  font-size: 12px;
  font-weight: 500;
  overflow-wrap: anywhere;
  min-width: 0;
}
.batch-item-heading > span {
  font-size: 11px;
  flex-shrink: 0;
}
.batch-output {
  margin: 4px 0;
  font-size: 10px;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.batch-item .inline-error,
.batch-item .muted,
.batch-footer p {
  margin: 5px 0;
  font-size: 11px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.batch-item .task-actions:empty {
  display: none;
}
.batch-footer {
  padding-top: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
}
.batch-footer > p {
  flex: 1;
  min-width: 180px;
}
.batch-footer > .inline-error,
.batch-footer > [role="status"] {
  flex-basis: 100%;
}
@media (max-width: 480px) {
  .batch-counts {
    column-gap: 16px;
  }
  .batch-footer > button {
    width: 100%;
  }
}
</style>
