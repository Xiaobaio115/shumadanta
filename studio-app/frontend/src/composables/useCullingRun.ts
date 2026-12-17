import { onScopeDispose, ref } from "vue";
import { ApiError } from "../api/client";
import {
  cullingApi,
  type CullingRun,
  type CullingRunSummary,
  type DecisionChange,
} from "../api/culling";
import { storage } from "../domain/storage";
import { useTasks } from "../stores/tasks";

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
interface PendingCreate {
  ids: string[];
  key: string;
}
// A closed dialog may still receive a create receipt after a newer dialog acts.
const createOwners = new Map<string, symbol>();
export function useCullingRun(projectId: string) {
  const tasks = useTasks();
  const run = ref<CullingRun | null>(null),
    recent = ref<CullingRunSummary[]>([]);
  const selectedId = ref(""),
    busy = ref(""),
    loading = ref(false),
    listing = ref(false);
  const readError = ref(""),
    actionError = ref(""),
    listError = ref(""),
    conflict = ref(false),
    storageError = ref(false);
  const lastKey = "culling:last:" + projectId,
    pendingKey = "culling:pending:" + projectId;
  let generation = 0,
    listGeneration = 0,
    disposed = false,
    timer: ReturnType<typeof setTimeout> | undefined;
  function remember(id: string) {
    storageError.value = !storage.write(lastKey, id);
  }
  function accept(value: CullingRun) {
    if (value.projectId !== projectId)
      throw new Error("分析结果不属于当前项目，请重新打开。 ");
    run.value = value;
    selectedId.value = value.id;
    recent.value = [
      value,
      ...recent.value.filter((item) => item.id !== value.id),
    ]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 20);
    value.items.forEach((item) => tasks.add(item.jobId));
    remember(value.id);
  }
  function schedule() {
    clearTimeout(timer);
    if (!disposed && selectedId.value && !conflict.value)
      timer = setTimeout(
        () => void refresh(false),
        run.value?.state === "RUNNING" || readError.value ? 1200 : 5000,
      );
  }
  async function refresh(explicit = true) {
    if (busy.value || !selectedId.value || (conflict.value && !explicit))
      return;
    const id = selectedId.value,
      ticket = ++generation;
    if (explicit) loading.value = true;
    clearTimeout(timer);
    try {
      const value = await cullingApi.get(id);
      if (disposed || ticket !== generation) return;
      accept(value);
      readError.value = "";
      if (explicit) {
        conflict.value = false;
        actionError.value = "";
      }
    } catch (error) {
      if (!disposed && ticket === generation)
        readError.value = "结果暂时无法更新：" + message(error);
    } finally {
      if (!disposed && ticket === generation) {
        loading.value = false;
        schedule();
      }
    }
  }
  async function list() {
    const ticket = ++listGeneration,
      previous = new Set(recent.value);
    listing.value = true;
    try {
      const value = await cullingApi.list(projectId);
      if (!disposed && ticket === listGeneration) {
        // Detail/action receipts accepted during this list are newer than its snapshot.
        const updated = recent.value.filter((item) => !previous.has(item));
        recent.value = [
          ...updated,
          ...value.items.filter(
            (item) => !updated.some((entry) => entry.id === item.id),
          ),
        ]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, 20);
        listError.value = "";
      }
    } catch (error) {
      if (!disposed && ticket === listGeneration)
        listError.value = "最近分析读取失败：" + message(error);
    } finally {
      if (!disposed && ticket === listGeneration) listing.value = false;
    }
  }
  async function choose(id: string) {
    if (busy.value) return;
    createOwners.delete(projectId);
    ++generation;
    clearTimeout(timer);
    selectedId.value = id;
    run.value = null;
    conflict.value = false;
    readError.value = actionError.value = "";
    loading.value = false;
    remember(id);
    if (id) await refresh();
  }
  async function init() {
    const remembered = storage.read<unknown>(lastKey, null);
    await list();
    if (disposed) return;
    // An explicit new-analysis selection is remembered as an empty string.
    const id =
      typeof remembered === "string" ? remembered : recent.value[0]?.id;
    if (id) await choose(id);
  }
  async function create(ids: string[]) {
    if (busy.value) return;
    const owner = Symbol();
    createOwners.set(projectId, owner);
    busy.value = "create";
    ++generation;
    clearTimeout(timer);
    actionError.value = "";
    const saved = storage.read<PendingCreate | null>(pendingKey, null);
    const pending =
      saved &&
      typeof saved.key === "string" &&
      JSON.stringify(saved.ids) === JSON.stringify(ids)
        ? saved
        : { ids: [...ids], key: crypto.randomUUID() };
    storageError.value = !storage.write(pendingKey, pending);
    try {
      const value = await cullingApi.create(
        projectId,
        pending.ids,
        pending.key,
      );
      // Keep a closed dialog's receipt only while no newer selection/create owns recovery.
      if (createOwners.get(projectId) === owner) {
        remember(value.id);
        if (
          storage.read<PendingCreate | null>(pendingKey, null)?.key ===
          pending.key
        )
          storage.remove(pendingKey);
      }
      value.items.forEach((item) => tasks.add(item.jobId));
      if (!disposed) {
        accept(value);
        conflict.value = false;
        readError.value = "";
      }
    } catch (error) {
      if (!disposed) actionError.value = "无法开始分析：" + message(error);
    } finally {
      if (createOwners.get(projectId) === owner) createOwners.delete(projectId);
      if (!disposed) {
        busy.value = "";
        schedule();
      }
    }
  }
  async function decide(items: DecisionChange[]) {
    const current = run.value;
    if (
      !current ||
      busy.value ||
      conflict.value ||
      current.state === "RUNNING" ||
      !items.length
    )
      return;
    busy.value = "decide";
    ++generation;
    clearTimeout(timer);
    actionError.value = "";
    try {
      const value = await cullingApi.decide(current.id, current.version, items);
      if (!disposed) {
        accept(value);
        readError.value = "";
      }
    } catch (error) {
      if (!disposed) {
        conflict.value = error instanceof ApiError && error.status === 409;
        actionError.value = conflict.value
          ? "选片决定已在另一处更新。本次修改未覆盖服务器结果，请重新载入后确认。"
          : "决定未确认保存，请刷新结果核对后重试：" + message(error);
      }
    } finally {
      if (!disposed) {
        busy.value = "";
        loading.value = false;
        schedule();
      }
    }
  }
  async function jobs(ids: string[], retry: boolean) {
    if (!ids.length || busy.value || !run.value) return;
    busy.value = retry ? "retry" : "cancel";
    ++generation;
    clearTimeout(timer);
    actionError.value = "";
    const results = await Promise.allSettled(
      ids.map((id) => (retry ? tasks.retry(id) : tasks.cancel(id))),
    );
    if (disposed) return;
    busy.value = "";
    const failures = results.filter(
      (value): value is PromiseRejectedResult => value.status === "rejected",
    );
    if (failures.length)
      actionError.value =
        failures.length + " 项操作失败：" + message(failures[0]!.reason);
    // Publish failures before yielding: a new selection/action may start during this read.
    // Retry may replace a run item's job ID; always re-fetch the authoritative run.
    await refresh(false);
  }
  onScopeDispose(() => {
    disposed = true;
    ++generation;
    clearTimeout(timer);
  });
  return {
    run,
    recent,
    selectedId,
    busy,
    loading,
    listing,
    readError,
    actionError,
    listError,
    conflict,
    storageError,
    init,
    list,
    choose,
    refresh,
    create,
    decide,
    jobs,
  };
}
