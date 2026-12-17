import { defineStore } from "pinia";
import { computed, onScopeDispose, ref } from "vue";
import { api } from "../api/client";
import type { Job, ExportBatch } from "../api/types";
import { storage } from "../domain/storage";
export const isTerminal = (job: Pick<Job, "state">) =>
  ["SUCCEEDED", "FAILED", "CANCELLED"].includes(job.state);
export const stateLabel: Record<string, string> = {
  QUEUED: "排队中",
  RUNNING: "处理中",
  RETRY_WAIT: "等待重试",
  CANCEL_REQUESTED: "正在取消",
  SUCCEEDED: "已完成",
  FAILED: "失败",
  CANCELLED: "已取消",
  READY: "可编辑",
  IMPORTING: "导入中",
  PROCESSING: "处理中",
  STALE: "待生成预览",
};

function restoredIds(key: string, limit: number) {
  const saved = storage.read<unknown>(key, []);
  return Array.isArray(saved)
    ? [
        ...new Set(
          saved.filter((id): id is string => typeof id === "string" && !!id),
        ),
      ].slice(-limit)
    : [];
}
export const useTasks = defineStore("tasks", () => {
  const jobs = ref<Record<string, Job>>({}),
    batches = ref<Record<string, ExportBatch>>({});
  const ids = ref(restoredIds("jobIds", 100)),
    batchIds = ref(restoredIds("batchIds", 25));
  const pollError = ref(""),
    batchErrors = ref<Record<string, string>>({});
  const photoNames = ref<Record<string, string>>({}),
    pendingActions = ref<string[]>([]);
  const active = computed(() =>
    Object.values(jobs.value).filter((job) => !isTerminal(job)),
  );
  const missingBatches = new Set<string>(),
    missingJobs = new Set<string>();
  const jobGeneration = new Map<string, number>(),
    batchGeneration = new Map<string, number>(),
    nameAttempts = new Map<string, number>();
  const actions = new Map<string, Promise<Job>>();
  let timer: ReturnType<typeof setTimeout> | undefined,
    running = false,
    disposed = false,
    timerGeneration = 0;
  let polling: Promise<void> | undefined;
  const listeners = new Set<(job: Job) => void>();
  const retryListeners = new Set<(oldId: string, job: Job) => void>();
  function onRetry(listener: (oldId: string, job: Job) => void) {
    retryListeners.add(listener);
    return () => retryListeners.delete(listener);
  }
  function onUpdate(listener: (job: Job) => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  function add(id: string) {
    if (disposed) return;
    if (!ids.value.includes(id)) {
      ids.value.push(id);
      storage.write("jobIds", ids.value.slice(-100));
    }
  }
  function invalidateJobRead(id: string) {
    const generation = (jobGeneration.get(id) ?? 0) + 1;
    jobGeneration.set(id, generation);
    return generation;
  }
  function set(job: Job) {
    if (disposed) return;
    invalidateJobRead(job.id);
    add(job.id);
    missingJobs.delete(job.id);
    jobs.value[job.id] = job;
    listeners.forEach((fn) => fn(job));
  }
  function addBatch(batch: ExportBatch) {
    if (disposed) return;
    batchGeneration.set(batch.id, (batchGeneration.get(batch.id) ?? 0) + 1);
    batches.value[batch.id] = batch;
    delete batchErrors.value[batch.id];
    missingBatches.delete(batch.id);
    if (!batchIds.value.includes(batch.id)) batchIds.value.push(batch.id);
    storage.write("batchIds", batchIds.value.slice(-25));
    batch.items.forEach((item) => add(item.jobId));
  }
  async function refreshBatch(id: string) {
    if (disposed) return;
    const generation = (batchGeneration.get(id) ?? 0) + 1;
    batchGeneration.set(id, generation);
    try {
      const batch = await api.batch(id);
      if (disposed || batchGeneration.get(id) !== generation) return;
      addBatch(batch);
      return batch;
    } catch (cause) {
      if (disposed || batchGeneration.get(id) !== generation) return;
      const missing = (cause as { status?: number }).status === 404;
      if (missing) missingBatches.add(id);
      batchErrors.value[id] = missing
        ? "此导出批次已不可用，请确认正在连接原来的本机服务。"
        : "批次状态暂时无法更新，连接恢复后自动重试。";
      throw cause;
    }
  }
  async function performPoll(force: boolean) {
    if (disposed) return;
    if (force) {
      missingBatches.clear();
      missingJobs.clear();
      nameAttempts.clear();
    }
    await Promise.allSettled(
      batchIds.value
        .filter(
          (id) =>
            !missingBatches.has(id) &&
            !batchBusy(id) &&
            (force ||
              batchErrors.value[id] ||
              !batches.value[id] ||
              batches.value[id]!.items.some((item) => !isTerminal(item))),
        )
        .map(refreshBatch),
    );
    if (disposed) return;
    const results = await Promise.allSettled(
      ids.value
        .filter(
          (id) =>
            !missingJobs.has(id) &&
            !actions.has(id) &&
            (!jobs.value[id] || !isTerminal(jobs.value[id]!)),
        )
        .map(async (id) => {
          const generation = invalidateJobRead(id);
          const current = () => !disposed && jobGeneration.get(id) === generation;
          try {
            const job = await api.job(id);
            if (current()) set(job);
          } catch (cause) {
            if (!current()) return;
            if ((cause as { status?: number }).status === 404) {
              missingJobs.add(id);
              ids.value = ids.value.filter((value) => value !== id);
              storage.write("jobIds", ids.value);
            }
            throw cause;
          }
        }),
    );
    if (disposed) return;
    pollError.value = results.some((result) => result.status === "rejected")
      ? "部分任务详情暂时无法更新，可刷新状态重试。"
      : "";
    const photoIds = [
      ...new Set(
        Object.values(batches.value).flatMap((batch) =>
          batch.items.map((item) => item.photoId),
        ),
      ),
    ];
    await Promise.allSettled(
      photoIds
        .filter(
          (id) =>
            !photoNames.value[id] &&
            Date.now() - (nameAttempts.get(id) ?? -Infinity) >= 30_000,
        )
        .map(async (id) => {
          nameAttempts.set(id, Date.now());
          const photo = await api.photo(id);
          if (!disposed) photoNames.value[id] = photo.displayName;
        }),
    );
  }
  function poll(force = false): Promise<void> {
    if (disposed) return Promise.resolve();
    if (polling) return force ? polling.then(() => poll(true)) : polling;
    polling = performPoll(force).finally(() => {
      polling = undefined;
    });
    return polling;
  }
  async function tick(generation: number) {
    await poll();
    if (running && timerGeneration === generation)
      timer = setTimeout(() => tick(generation), 1100);
  }
  function start() {
    if (disposed || running) return;
    running = true;
    void tick(++timerGeneration);
  }
  function stop() {
    running = false;
    timerGeneration++;
    clearTimeout(timer);
  }
  onScopeDispose(() => {
    disposed = true;
    stop();
    listeners.clear();
    retryListeners.clear();
  });
  function batchForJob(id: string) {
    return (
      String(jobs.value[id]?.request.batchId ?? "") ||
      Object.values(batches.value).find((batch) =>
        batch.items.some((item) => item.jobId === id),
      )?.id ||
      ""
    );
  }
  function batchBusy(id: string) {
    return pendingActions.value.some((jobId) => batchForJob(jobId) === id);
  }
  function changeJob(id: string, retry: boolean): Promise<Job> {
    if (disposed) return Promise.reject(new Error("任务中心已关闭。"));
    const existing = actions.get(id);
    if (existing) return existing;
    // Reads issued before this action cannot describe its outcome, even if it fails.
    const generation = invalidateJobRead(id);
    const batchId = batchForJob(id);
    if (batchId)
      batchGeneration.set(batchId, (batchGeneration.get(batchId) ?? 0) + 1);
    pendingActions.value.push(id);
    const operation = (async () => {
      const job = await (retry ? api.retry(id) : api.cancel(id));
      if (disposed) return job;
      // A separately published update may already be newer than the cancel receipt.
      if (retry || jobGeneration.get(id) === generation) set(job);
      if (retry) retryListeners.forEach((listener) => listener(id, job));
      const targetBatch = String(job.request.batchId ?? "") || batchId;
      if (job.type === "EXPORT" && targetBatch) {
        // Adopt the replacement before the refresh so old terminal rows cannot enable ZIP.
        const item = batches.value[targetBatch]?.items.find(
          (value) => value.jobId === id,
        );
        if (item) {
          const accepted = jobs.value[job.id] ?? job;
          item.jobId = accepted.id;
          item.state = accepted.state;
          item.artifacts = accepted.artifacts;
        }
        await refreshBatch(targetBatch).catch(() => {});
      }
      return job;
    })().finally(() => {
      if (disposed) return;
      pendingActions.value = pendingActions.value.filter(
        (value) => value !== id,
      );
      actions.delete(id);
    });
    actions.set(id, operation);
    return operation;
  }
  return {
    jobs,
    batches,
    ids,
    batchIds,
    active,
    pollError,
    batchErrors,
    photoNames,
    pendingActions,
    add,
    set,
    addBatch,
    refreshBatch,
    batchBusy,
    onUpdate,
    onRetry,
    poll,
    start,
    stop,
    cancel: (id: string) => changeJob(id, false),
    retry: (id: string) => changeJob(id, true),
  };
});
