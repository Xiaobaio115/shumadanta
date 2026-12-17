import { computed, onScopeDispose, ref, watch } from "vue";
import { defineStore } from "pinia";
import { api, artifactUrl } from "../api/client";
import type { Job, PreviewTicket, Recipe } from "../api/types";
import { clone, matchesPreview, recipeEqual, recipeHash } from "../domain/recipe";
import { recipeEditError } from "../domain/reshape";
import { jobFailureReason } from "../domain/export-batches";
import { planRecipe, type AssistantPlanId } from "../domain/assistant";
import { draftFaceJob, useEditor } from "./editor";
import { useWorkspace } from "./workspace";
import { useTasks, isTerminal } from "./tasks";
export interface AssistantCandidate {
  id: number; photoId: string; projectId: string; revisionId: string; photoVersion: number; generation: number;
  faceLandmarksJobId?: string;
  sourceRecipe: Recipe; recipe: Recipe; sourceHash: string; hash: string; name: string;
  steps: { key: string; label: string; value: number }[];
  ticket?: PreviewTicket; previewUrl: string;
  state: "preparing" | "queued" | "running" | "ready" | "failed" | "stale" | "applying" | "applied";
  message: string;
}
export const useAssistant = defineStore("assistant", () => {
  const editor = useEditor(), ws = useWorkspace(), tasks = useTasks();
  const candidate = ref<AssistantCandidate>(), error = ref("");
  let sequence = 0, controller: AbortController | undefined, committing = false;
  let document: typeof editor.active;
  function matches(c: AssistantCandidate) {
    const doc = editor.active;
    return editor.canEdit && doc === document && ws.photoId === c.photoId && ws.projectId === c.projectId && doc?.photo.id === c.photoId && doc.basisId === c.revisionId && doc.photo.version === c.photoVersion && doc.generation === c.generation && doc.faceLandmarksJobId === c.faceLandmarksJobId && recipeEqual(doc.draft, c.sourceRecipe);
  }
  function stale(c: AssistantCandidate, message = "照片、草稿或版本已变化，旧方案不可确认，请重新生成方案。") {
    c.state = "stale"; c.message = message; controller?.abort();
  }
  const isStale = (c: AssistantCandidate) => c.state === "stale";
  const canApply = computed(() => !!candidate.value && candidate.value.state === "ready" && !!candidate.value.previewUrl && matches(candidate.value));
  const generating = computed(() => !!candidate.value && ["preparing", "queued", "running"].includes(candidate.value.state));
  watch(() => [ws.photoId, ws.projectId, editor.active, editor.active?.generation, editor.active?.faceLandmarksJobId, editor.active?.basisId, editor.active?.photo.version, editor.canEdit, JSON.stringify(editor.active?.draft)], () => {
    const c = candidate.value;
    if (!committing && c && !["stale", "applied"].includes(c.state) && !matches(c)) stale(c);
  }, { flush: "sync" });
  function onJob(job: Job) {
    const c = candidate.value;
    if (!c?.ticket || ["stale", "applied", "applying"].includes(c.state) || c.ticket.jobId !== job.id) return;
    if (!matches(c)) { stale(c); return; }
    // Never lend this ticket to the editor. All identity fields must match, even for failure/progress.
    if (job.photoId !== c.photoId || job.revisionId !== c.revisionId || job.request.basisRevisionId !== c.revisionId || job.request.draftHash !== c.hash || job.request.renderKey !== c.ticket.renderKey) return;
    if (matchesPreview({ photoId: c.photoId, basisRevisionId: c.revisionId, draftHash: c.hash }, c.ticket, job)) {
      const image = job.artifacts.find(a => a.role === "PREVIEW");
      c.previewUrl = artifactUrl(image?.id); c.state = image ? "ready" : "failed";
      c.message = image ? "候选效果已就绪；确认后一次性写入草稿，可一次撤销。" : "候选任务未返回真实预览产物，请重新生成。";
    } else if (isTerminal(job)) {
      c.state = "failed";
      c.message = job.state === "FAILED"
        ? `${jobFailureReason(job)} 候选未写入草稿；处理后请重新生成。`
        : job.errorCode ?? "候选预览未完成，请重新生成。";
    }
    else { c.state = job.state === "RUNNING" ? "running" : "queued"; c.message = job.state === "RUNNING" ? "正在生成独立候选预览" : "候选预览排队中"; }
  }
  const unsubscribe = tasks.onUpdate(onJob);
  const unsubscribeRetry = tasks.onRetry((oldId, job) => {
    const c = candidate.value;
    if (c?.ticket?.jobId === oldId && matches(c) && !["stale", "applied", "applying"].includes(c.state) && job.photoId === c.photoId && job.request.basisRevisionId === c.revisionId && job.request.draftHash === c.hash && job.request.renderKey === c.ticket.renderKey) { c.ticket = { ...c.ticket, jobId: job.id }; onJob(job); }
  });
  function clear() { sequence++; controller?.abort(); candidate.value = undefined; error.value = ""; }
  async function generate(planId: AssistantPlanId) {
    clear(); const request = sequence; const doc = editor.active; if (!doc || !editor.canEdit) { error.value = "请先选择可编辑照片并处理恢复或版本冲突。"; return; }
    try {
      const validation = recipeEditError(doc.draft); if (validation) throw new Error(validation);
      const result = planRecipe(doc.draft, planId);
      if (recipeEqual(result.recipe, doc.draft)) throw new Error("当前草稿已使用这些方案数值，请选择其他方案。");
      document = doc;
      candidate.value = { id: sequence, photoId: doc.photo.id, projectId: doc.photo.projectId, revisionId: doc.basisId, photoVersion: doc.photo.version, generation: doc.generation, faceLandmarksJobId: draftFaceJob(doc, result.recipe), sourceRecipe: clone(doc.draft), sourceHash: "", hash: "", ...result, previewUrl: "", state: "preparing", message: "正在准备本地确定性方案" };
      const c = candidate.value;
      const [sourceHash, hash] = await Promise.all([recipeHash(c.sourceRecipe), recipeHash(c.recipe)]);
      if (candidate.value !== c || isStale(c) || !matches(c)) return;
      c.sourceHash = sourceHash; c.hash = hash; controller = new AbortController();
      const args = [c.photoId, c.photoVersion, c.revisionId, clone(c.recipe), c.hash, controller.signal] as const;
      const ticket = c.faceLandmarksJobId
        ? await api.draft(...args, "EXACT", c.faceLandmarksJobId)
        : await api.draft(...args);
      tasks.add(ticket.jobId);
      if (candidate.value !== c || isStale(c) || !matches(c)) return;
      if (ticket.revisionId !== c.revisionId || ticket.draftHash !== c.hash) throw new Error("候选预览身份不匹配，请重新生成。");
      c.ticket = ticket; c.state = "queued"; c.message = "候选预览排队中";
      const existing = tasks.jobs[ticket.jobId]; if (existing) onJob(existing);
    } catch (e) {
      if (request !== sequence || (e instanceof Error && e.name === "AbortError")) return;
      const c = candidate.value;
      const message = e instanceof Error ? e.message : String(e);
      if (c && c.id === sequence && !isStale(c)) { c.state = "failed"; c.message = message; } else if (!c) error.value = message;
    }
  }
  async function apply() {
    const c = candidate.value;
    if (!c || !canApply.value) return false;
    c.state = "applying"; c.message = "正在核对正式版本";
    try {
      const [remote, currentHash] = await Promise.all([api.photo(c.photoId), recipeHash(editor.active!.draft)]);
      if (candidate.value !== c) return false;
      if (!matches(c) || isStale(c) || currentHash !== c.sourceHash) { stale(c); return false; }
      if (remote.id !== c.photoId || remote.currentRevisionId !== c.revisionId || remote.version !== c.photoVersion) { stale(c, "服务器版本已变化，旧方案不可确认。请重新加载照片后重新生成方案。"); return false; }
      const validation = recipeEditError(c.recipe); if (validation) throw new Error(validation);
      committing = true;
      const applied = editor.update(r => Object.assign(r, clone(c.recipe)));
      committing = false;
      if (!applied) { stale(c); return false; }
      c.state = "applied"; c.message = "方案已写入草稿，可通过撤销草稿一次恢复。"; return true;
    } catch (e) {
      committing = false;
      if (candidate.value === c && !isStale(c)) { c.state = "ready"; c.message = "版本核对失败，尚未写入草稿：" + (e instanceof Error ? e.message : String(e)); }
      return false;
    }
  }
  onScopeDispose(() => { controller?.abort(); unsubscribe(); unsubscribeRetry(); });
  return { candidate, error, generating, canApply, generate, apply, clear };
});
