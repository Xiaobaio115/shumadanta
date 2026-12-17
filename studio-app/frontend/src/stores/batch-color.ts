import { computed, onScopeDispose, ref, watch } from "vue";
import { defineStore } from "pinia";
import { api } from "../api/client";
import type { Recipe } from "../api/types";
import { applyColorPreset, colorPreset, parseColorPreset, type ColorPreset } from "../domain/color-preset";
import { freezeColorPreset, verifyFrozenColorPreset, type FrozenColorPreset } from "../domain/frozen-color-preset";
import { clone, recipeEqual, recipeHash } from "../domain/recipe";
import { findLocalDraft } from "../domain/draft-storage";
import { storage } from "../domain/storage";
import { useEditor, type EditorDocument } from "./editor";
import { useWorkspace } from "./workspace";
export interface BatchColorItem {
  photoId: string; name: string; status: "PENDING" | "CHECKING" | "APPLIED" | "UNCHANGED" | "SOURCE" | "REVIEW";
  message: string; basisId?: string; version?: number; sourceSha256?: string; draftHash?: string;
}
export interface BatchColorRun {
  version: 1; id: string; projectId: string; createdAt: string; finishedAt?: string;
  snapshot: FrozenColorPreset; sourcePhotoId: string | null; items: BatchColorItem[];
}
interface FrozenTarget {
  document: EditorDocument; draft: Recipe; generation: number; basisId: string; version: number;
  sourceSha256: string; width: number | null; height: number | null;
}
const text = (e: unknown) => e instanceof Error ? e.message : "处理失败，请复核后重试。";
const key = (id: string) => "batch-color:" + id;
function validReceipt(value: unknown, projectId: string): value is BatchColorRun {
  if (!value || typeof value !== "object") return false;
  const r = value as BatchColorRun;
  try {
    parseColorPreset(JSON.stringify(r.snapshot?.preset));
    if (!/^[a-f0-9]{64}$/.test(r.snapshot.contentSha256) ||
        (r.snapshot.lutSha256 !== null && !/^[a-f0-9]{64}$/.test(r.snapshot.lutSha256)) ||
        (r.snapshot.origin === "FILE" && (typeof r.snapshot.fileName !== "string" || r.snapshot.fileName.length > 180))) return false;
  } catch { return false; }
  return r.version === 1 && r.projectId === projectId && typeof r.id === "string" && typeof r.createdAt === "string" &&
    !!r.snapshot && ["CURRENT", "FILE"].includes(r.snapshot.origin) &&
    (r.sourcePhotoId === null || typeof r.sourcePhotoId === "string") &&
    Array.isArray(r.items) && r.items.length > 0 && r.items.length <= 20 &&
    new Set(r.items.map(i => i?.photoId)).size === r.items.length &&
    r.items.every(i => !!i && typeof i.photoId === "string" && i.photoId.length > 0 && i.photoId.length <= 200 &&
      typeof i.name === "string" && typeof i.message === "string" && ["PENDING", "CHECKING", "APPLIED", "UNCHANGED", "SOURCE", "REVIEW"].includes(i.status));
}
export const useBatchColor = defineStore("batch-color", () => {
  const ws = useWorkspace(), editor = useEditor();
  const runs = ref<Record<string, BatchColorRun>>({}), running = ref(false), stopRequested = ref(false);
  const error = ref(""), storageError = ref(false);
  const current = computed(() => runs.value[ws.projectId]);
  let disposed = false, projectEpoch = 0;
  const requests = new Set<AbortController>();
  function abortRequests() { for (const c of requests) c.abort(new Error("项目已切换或关闭，本项未继续应用。")); }
  async function bounded<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const c = new AbortController(); requests.add(c);
    const timeout = setTimeout(() => c.abort(new Error("本机服务响应超时，本项未应用；请检查服务后重试。")), 30000);
    let abort: () => void = () => {};
    const interrupted = new Promise<never>((_, reject) => { abort = () => reject(c.signal.reason); c.signal.addEventListener("abort", abort, { once: true }); });
    try { return await Promise.race([action(c.signal), interrupted]); }
    finally { clearTimeout(timeout); c.signal.removeEventListener("abort", abort); requests.delete(c); }
  }
  onScopeDispose(() => { disposed = true; projectEpoch++; abortRequests(); });
  watch(() => ws.projectId, (id, previous) => {
    if (id !== previous) { projectEpoch++; abortRequests(); }
    if (!id || runs.value[id]) return;
    const saved = storage.read<unknown>(key(id), null);
    if (!validReceipt(saved, id)) return;
    for (const item of saved.items) if (["PENDING", "CHECKING"].includes(item.status)) {
      item.status = "REVIEW"; item.message = "上次处理已中断；请检查草稿，再按当前版本重试。";
    }
    runs.value[id] = saved;
  }, { immediate: true, flush: "sync" });
  function persist(run: BatchColorRun) { storageError.value = !storage.write(key(run.projectId), run); return !storageError.value; }
  function ensure(run: BatchColorRun, epoch: number) {
    if (disposed || projectEpoch !== epoch || ws.projectId !== run.projectId) throw new Error("项目已切换，未继续修改该照片。");
  }
  function supported(preset: ColorPreset) {
    if (preset.advancedColor && !ws.capabilities?.tools.some(t => t.toolId === "ADVANCED_COLOR" && t.availability === "READY"))
      throw new Error("处理服务尚未支持专业调色，未应用此预设。");
  }
  function clean(doc: EditorDocument | undefined) {
    if (!doc) throw new Error("照片未能加载，请检查导入状态。");
    if (findLocalDraft(doc.photo.id) !== null || doc.dirty || doc.recovery)
      throw new Error("已有未保存或待恢复草稿（可能来自另一窗口），请先检查照片。");
    if (doc.busy || doc.conflict || doc.storageError) throw new Error("照片正在处理、存在版本冲突或草稿存储异常，请先复核。");
    if (doc.draft.schemaVersion !== 2) throw new Error("该配方版本不支持批量调色。");
    return doc;
  }
  function checkLocal(run: BatchColorRun, item: BatchColorItem, f: FrozenTarget, epoch: number) {
    ensure(run, epoch); const doc = clean(editor.documents[item.photoId]);
    if (doc !== f.document || doc.draft !== f.draft || doc.generation !== f.generation || doc.basisId !== f.basisId ||
        doc.photo.version !== f.version || doc.draft.source?.originalSha256 !== f.sourceSha256)
      throw new Error("排队期间照片或草稿已变化，本项待复核。");
  }
  async function checkServer(run: BatchColorRun, item: BatchColorItem, f: FrozenTarget, epoch: number) {
    const photo = await bounded(signal => api.photo(item.photoId, signal)); checkLocal(run, item, f, epoch);
    if (photo.id !== item.photoId || photo.projectId !== run.projectId || photo.version !== f.version ||
        photo.currentRevisionId !== f.basisId || photo.currentRevision?.recipe.source?.originalSha256 !== f.sourceSha256 ||
        photo.width !== f.width || photo.height !== f.height) {
      f.document.conflict = true;
      throw new Error("照片正式版本已变化，请检查照片并处理版本冲突，再重试本项。");
    }
  }
  async function capture(run: BatchColorRun, item: BatchColorItem, epoch: number): Promise<FrozenTarget> {
    ensure(run, epoch);
    await bounded(async signal => { await editor.open(item.photoId, false, signal); signal.throwIfAborted(); });
    ensure(run, epoch); const doc = clean(editor.documents[item.photoId]);
    if (doc.photo.projectId !== run.projectId || doc.draft.source?.photoId !== item.photoId || doc.base.source?.photoId !== item.photoId ||
        !doc.base.source || doc.base.source.originalSha256 !== doc.draft.source.originalSha256) throw new Error("照片或原图身份不属于本次选集。");
    const f = { document: doc, draft: doc.draft, generation: doc.generation, basisId: doc.basisId, version: doc.photo.version,
      sourceSha256: doc.base.source.originalSha256, width: doc.photo.width, height: doc.photo.height };
    Object.assign(item, { basisId: f.basisId, version: f.version, sourceSha256: f.sourceSha256 });
    await checkServer(run, item, f, epoch); return f;
  }
  function review(item: BatchColorItem, message: string) { item.status = "REVIEW"; item.message = message; }
  async function execute(run: BatchColorRun, items: BatchColorItem[], preset: ColorPreset, epoch: number) {
    const frozen = new Map<string, FrozenTarget>(); delete run.finishedAt;
    try {
      // All target baselines are captured before the first write. A late edit never silently becomes a new baseline.
      for (const item of items) {
        if (item.status === "SOURCE") continue;
        if (stopRequested.value) { review(item, "尚未处理，已停止；可单独重试。"); continue; }
        try { frozen.set(item.photoId, await capture(run, item, epoch)); } catch (e) { review(item, text(e)); }
        persist(run);
      }
      for (const item of items) {
        const f = frozen.get(item.photoId); if (!f) continue;
        if (stopRequested.value) { review(item, "尚未处理，已停止；可单独重试。"); persist(run); continue; }
        try {
          supported(preset); checkLocal(run, item, f, epoch);
          item.status = "CHECKING"; item.message = "正在复核版本与固定预设";
          if (!persist(run)) throw new Error("批次记录无法保存，未继续修改本项；请释放本机存储后重试。");
          await checkServer(run, item, f, epoch);
          const next = clone(f.draft); applyColorPreset(next, preset);
          // Hash the exact result before the final synchronous write, then recheck all local guards.
          const draftHash = await recipeHash(next); checkLocal(run, item, f, epoch);
          if (recipeEqual(next, f.draft)) { item.status = "UNCHANGED"; item.message = "调色参数已相同，未创建新的草稿操作。"; }
          else {
            if (!editor.updateCleanDocument(item.photoId, f, draft => applyColorPreset(draft, preset))) throw new Error("草稿已变化或预设无效，本项未应用。");
            item.status = "APPLIED"; item.message = "已生成调色草稿，构图和局部选区保持；请检查预览后保存。";
          }
          item.draftHash = draftHash;
        } catch (e) { review(item, text(e)); }
        persist(run);
      }
    } finally { run.finishedAt = new Date().toISOString(); persist(run); }
  }
  async function start(ids: string[], presetText: string, origin: "CURRENT" | "FILE", sourcePhotoId: string | null = null, fileName?: string) {
    if (running.value) return;
    error.value = ""; stopRequested.value = false;
    const targets = [...new Set(ids)], projectId = ws.projectId, epoch = projectEpoch;
    if (ws.mode !== "studio" || !projectId || !targets.length || targets.length > 20 || (origin === "CURRENT" && targets.every(id => id === sourcePhotoId))) {
      error.value = "请在专业工作室选择1–20张照片；同步当前调色时需包含其他目标照片。"; return;
    }
    running.value = true;
    try {
      const snapshot = await freezeColorPreset(presetText, origin, fileName), preset = await verifyFrozenColorPreset(snapshot); supported(preset);
      const run: BatchColorRun = { version: 1, id: crypto.randomUUID(), projectId, createdAt: new Date().toISOString(), snapshot,
        sourcePhotoId: origin === "CURRENT" ? sourcePhotoId : null, items: targets.map(photoId => ({ photoId,
          name: ws.photoCache[photoId]?.displayName ?? photoId, status: photoId === sourcePhotoId && origin === "CURRENT" ? "SOURCE" : "PENDING",
          message: photoId === sourcePhotoId && origin === "CURRENT" ? "参考照片保留当前草稿，不重复应用。" : "等待复核" })) };
      ensure(run, epoch); runs.value[projectId] = run; const stored = runs.value[projectId]!;
      if (!persist(stored)) { for (const item of stored.items) if (item.status !== "SOURCE") review(item, "批次记录无法保存，未开始应用。"); throw new Error("批次记录无法保存，请释放本机存储后重试。"); }
      await execute(stored, stored.items, preset, epoch);
    } catch (e) { error.value = text(e); }
    finally { running.value = false; }
  }
  async function startCurrent(ids: string[]) {
    if (!editor.active || !editor.canEdit) { error.value = "请先打开可编辑的参考照片。"; return; }
    await start(ids, JSON.stringify(colorPreset(editor.active.draft, "当前照片调色")), "CURRENT", editor.active.photo.id);
  }
  async function retry(photoId: string) {
    const run = current.value, item = run?.items.find(i => i.photoId === photoId), epoch = projectEpoch;
    if (running.value || ws.mode !== "studio" || !run || !item || item.status !== "REVIEW") return;
    running.value = true; error.value = ""; stopRequested.value = false;
    try {
      if (!validReceipt(run, ws.projectId)) throw new Error("批次记录无效，请重新创建批次。");
      const preset = await verifyFrozenColorPreset(clone(run.snapshot)); supported(preset); ensure(run, epoch);
      item.status = "PENDING"; item.message = "按当前版本重新检查";
      if (!persist(run)) { review(item, "批次记录无法保存，未重试。"); throw new Error("批次记录无法保存，未重试。"); }
      await execute(run, [item], preset, epoch);
    } catch (e) { error.value = text(e); }
    finally { running.value = false; }
  }
  function stop() { stopRequested.value = true; }
  return { current, running, stopRequested, error, storageError, start, startCurrent, retry, stop };
});
