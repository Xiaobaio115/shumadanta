import { defineStore } from "pinia";
import { computed, ref, onScopeDispose, watch } from "vue";
import { api, ApiError, artifactUrl } from "../api/client";
import type {
  Photo,
  Recipe,
  Revision,
  PreviewTicket,
  PreviewQuality,
  Job,
  ColorParams,
  Crop,
} from "../api/types";
import {
  clone,
  zeroColor,
  recipeEqual,
  recipeHash,
  matchesPreview,
  normalizeCrop,
} from "../domain/recipe";
import { recipeEditError, normalizeEditableRecipe } from "../domain/reshape";
import { geometryTransitionError, requiresFaceLandmarks } from "../domain/geometry-transition";
import { jobFailureReason } from "../domain/export-batches";
import { framingKey } from "../domain/overlay-transform";
import { createDraftStorage } from "../domain/draft-storage";
import { useWorkspace } from "./workspace";
import { useTasks, isTerminal } from "./tasks";
import { useUi, type DialogChoice } from "./ui";
function previewFailureReason(job: Job, fallback: string) {
  // Existing tools interpret their own error codes (for example empty hair masks).
  return (job.errorCode?.startsWith("SUPER_RESOLUTION_") || job.errorCode === "MEMORY_BUDGET_EXCEEDED" || job.errorCode === "CLARITY_PROTECTED_UNAVAILABLE") ? jobFailureReason(job) : job.errorCode ?? fallback;
}
interface DraftSnapshot {
  recipe: Recipe;
  faceLandmarksJobId?: string;
}
export interface Recovery extends DraftSnapshot {
  projectId: string;
  photoId: string;
  basisRevisionId: string;
  draftHash: string;
  savedAt: string;
}
export interface EditorDocument {
  photo: Photo;
  history: Revision[];
  basisId: string;
  base: Recipe;
  draft: Recipe;
  faceLandmarksJobId?: string;
  hash: string;
  dirty: boolean;
  busy: boolean;
  previewUrl: string;
  originalUrl: string;
  originalPreviewGeneration: number;
  originalPreviewState: string;
  originalPreviewError: string;
  draftPreviewQuality: PreviewQuality;
  previewQuality: PreviewQuality | null;
  requestedPreviewQuality: PreviewQuality;
  previewFraming: string | null;
  previewGeneration: number;
  previewState: string;
  previewError: string;
  conflict: boolean;
  storageError: boolean;
  generation: number;
  ticket?: PreviewTicket;
  recovery?: Recovery;
  cropEditing: boolean;
}
const faceReferenceError = "无法确认本次五官调整的精细定位。请归零或移除旧目标后重新定位。";
function sameSource(id: string, base: Recipe, next: Recipe) {
  return base.source?.photoId === id && next.source?.photoId === id &&
    base.source.originalSha256 === next.source.originalSha256 && base.source.orientation === next.source.orientation;
}
function validReference(id: unknown): id is string {
  return typeof id === "string" && !!id && id.trim() === id;
}
// Only a draft or its unchanged active subsequence may reuse a stored job.
// A new edit needs the live proof checked by the parametric geometry store.
export function draftFaceJob(doc: EditorDocument, recipe = doc.draft): string | undefined {
  if (!requiresFaceLandmarks(doc.base.geometry, recipe.geometry)) return undefined;
  if (!validReference(doc.faceLandmarksJobId) || !sameSource(doc.photo.id, doc.base, recipe) ||
      requiresFaceLandmarks(doc.draft.geometry, recipe.geometry)) throw new Error(faceReferenceError);
  return doc.faceLandmarksJobId;
}
function snapshot(doc: EditorDocument): DraftSnapshot {
  return { recipe: clone(doc.draft), faceLandmarksJobId: doc.faceLandmarksJobId };
}
interface AuxiliaryPreview {
  photoId: string;
  kind: "original" | "saved";
  revisionId: string;
  generation: number;
  renderKey: string;
}
export const useEditor = defineStore("editor", () => {
  const draftStorage = createDraftStorage();
  const documents = ref<Record<string, EditorDocument>>({}),
    loading = ref(false),
    loadErrors = ref<Record<string, string>>({});
  const active = computed(() => documents.value[useWorkspace().photoId]);
  const canEdit = computed(
    () =>
      !!active.value &&
      active.value.draft.schemaVersion === 2 &&
      !active.value.busy &&
      !active.value.conflict &&
      !active.value.recovery,
  );
  // Explicit baseline resets invalidate external candidates even when the revision ID stays unchanged.
  const baselineEpoch = ref(0);
  const draftHistory = ref<Record<string, { past: DraftSnapshot[]; future: DraftSnapshot[] }>>({});
  const canUndoDraft = computed(() => canEdit.value && !!draftHistory.value[useWorkspace().photoId]?.past.length);
  const canRedoDraft = computed(() => canEdit.value && !!draftHistory.value[useWorkspace().photoId]?.future.length);
  function clearDraftHistory(id: string) { delete draftHistory.value[id]; }
  const timers = new Map<string, ReturnType<typeof setTimeout>>(),
    controllers = new Map<string, AbortController>();
  const auxiliary = new Map<string, AuxiliaryPreview[]>();
  const conflictErrors = new Map<string, symbol>();
  function reportDocumentError(doc: EditorDocument, error: unknown) {
    const ticket = useUi().fail(error);
    if (doc.conflict) conflictErrors.set(doc.photo.id, ticket);
  }
  const opening = new Set<string>();
  let unsubscribe: (() => void) | undefined,
    unsubscribeRetry: (() => void) | undefined;
  onScopeDispose(() => {
    timers.forEach(clearTimeout);
    controllers.forEach((c) => c.abort());
    unsubscribe?.();
    unsubscribeRetry?.();
  });
  let navigation = 0,
    initialized = false;
  function init() {
    if (initialized) return;
    initialized = true;
    unsubscribe = useTasks().onUpdate(onJob);
    unsubscribeRetry = useTasks().onRetry((oldId, job) => {
      const doc = documents.value[job.photoId];
      if (
        doc?.ticket?.jobId === oldId &&
        doc.hash === job.request.draftHash &&
        doc.basisId === job.request.basisRevisionId &&
        doc.ticket.renderKey === job.request.renderKey &&
        doc.ticket.previewQuality === (job.request.previewQuality ?? "EXACT")
      ) {
        doc.ticket = { ...doc.ticket, jobId: job.id };
        onJob(job);
      }
      const old = auxiliary.get(oldId)?.filter(entry => entry.renderKey === job.request.renderKey);
      if (old?.length && (job.request.previewQuality ?? "EXACT") === "EXACT") {
        auxiliary.set(job.id, old);
        onJob(job);
      }
    });
  }
  function invalidate(doc: EditorDocument) {
    doc.generation++;
    invalidatePreview(doc);
  }
  function invalidatePreview(doc: EditorDocument) {
    doc.previewGeneration++;
    clearTimeout(timers.get(doc.photo.id));
    controllers.get(doc.photo.id)?.abort();
    if (doc.ticket) {
      const job = useTasks().jobs[doc.ticket.jobId];
      if (!job || !isTerminal(job))
        void api.cancel(doc.ticket.jobId).catch(() => {});
      doc.ticket = undefined;
    }
  }
  async function open(id: string, activate = true, signal?: AbortSignal) {
    init();
    const generation = activate ? ++navigation : navigation;
    const ws = useWorkspace();
    if (activate) ws.photoId = id;
    if (!id) return;
    if (activate) ws.remember(id);
    if (documents.value[id] || opening.has(id)) {
      loading.value = opening.has(id);
      return;
    }
    opening.add(id);
    delete loadErrors.value[id];
    loading.value = true;
    try {
      const [photo, revisions] = await Promise.all([
        api.photo(id, signal),
        api.revisions(id, signal),
      ]);
      signal?.throwIfAborted();
      if (activate && photo.projectId !== ws.projectId)
        throw new Error("照片不属于当前项目。");
      ws.cache(photo);
      if (!photo.currentRevisionId || !photo.currentRevision) return;
      const current = photo.currentRevision;
      if (current.recipe.schemaVersion === 2) {
        const error = recipeEditError(current.recipe);
        if (error) throw new Error(error);
        normalizeEditableRecipe(current.recipe);
      }
      documents.value[id] = {
        photo,
        history: revisions.items,
        basisId: current.id,
        base: clone(current.recipe),
        draft: clone(current.recipe),
        hash: "",
        dirty: false,
        busy: false,
        previewUrl: artifactUrl(photo.previewArtifactId),
        originalUrl:
          current.seq === 0 && photo.previewQuality === "EXACT" ? artifactUrl(photo.previewArtifactId) : "",
        originalPreviewGeneration: 0,
        originalPreviewState: "",
        originalPreviewError: "",
        draftPreviewQuality: "FAST",
        previewQuality: photo.previewArtifactId ? photo.previewQuality : null,
        requestedPreviewQuality: "EXACT",
        previewFraming: photo.previewArtifactId ? framingKey(current.recipe) : null,
        previewGeneration: 0,
        previewState: "",
        previewError: "",
        conflict: false,
        storageError: false,
        generation: 0,
        cropEditing: false,
      };
      const doc = documents.value[id]!;
      const recovery = draftStorage.open(id);
      if (
        recovery &&
        recovery.photoId === id &&
        recovery.projectId === photo.projectId &&
        recovery.recipe?.schemaVersion === 2
      ) {
        if (!recipeEditError(recovery.recipe) && (await recipeHash(recovery.recipe)) === recovery.draftHash)
          doc.recovery = recovery;
        else useUi().error = "本机草稿校验失败，未自动应用。正式版本仍然保留。";
      }
      if (!doc.previewUrl || doc.previewQuality !== "EXACT") await savedPreview(doc);
      if (!doc.originalUrl) await originalPreview(doc);
    } catch (e) {
      loadErrors.value[id] = e instanceof Error ? e.message : String(e);
      useUi().fail(e);
    } finally {
      opening.delete(id);
      if (generation === navigation || ws.photoId === id) loading.value = false;
    }
  }
  function trackAuxiliary(ticket: PreviewTicket, entry: AuxiliaryPreview) {
    // Saved and original previews can share a cached job at revision zero.
    const entries = auxiliary.get(ticket.jobId) ?? [];
    auxiliary.set(ticket.jobId, [...entries.filter(old => old.photoId !== entry.photoId || old.kind !== entry.kind), entry]);
    useTasks().add(ticket.jobId);
    const existing = useTasks().jobs[ticket.jobId];
    if (existing) onJob(existing);
  }
  async function originalPreview(doc: EditorDocument) {
    const generation = ++doc.originalPreviewGeneration;
    doc.originalPreviewError = "";
    doc.originalPreviewState = "正在生成原始预览";
    const current = () => documents.value[doc.photo.id] === doc && doc.originalPreviewGeneration === generation;
    const original = doc.history.find((r) => r.seq === 0);
    if (!original || original.recipeVersion !== 2) {
      doc.originalPreviewState = "";
      doc.originalPreviewError = "原始版本不可用，无法重新生成原图预览。";
      return;
    }
    try {
      const ticket = await api.preview(doc.photo.id, original.id);
      if (!current()) return;
      if (ticket.previewQuality !== "EXACT" || ticket.revisionId !== original.id)
        throw new Error("原始预览身份或质量不匹配。");
      trackAuxiliary(ticket, {
        photoId: doc.photo.id,
        kind: "original",
        revisionId: original.id,
        generation,
        renderKey: ticket.renderKey,
      });
    } catch (e) {
      if (!current()) return;
      doc.originalPreviewState = "";
      doc.originalPreviewError = `原始预览不可用：${e instanceof Error ? e.message : e}`;
    }
  }
  async function savedPreview(doc: EditorDocument) {
    if (doc.draft.schemaVersion !== 2) {
      doc.previewError = "此历史使用 v1 配方，M1 无法重新渲染。";
      return;
    }
    const generation = doc.previewGeneration;
    const revisionId = doc.basisId;
    doc.requestedPreviewQuality = "EXACT";
    doc.previewState = "正在请求已保存版本预览";
    try {
      const ticket = await api.preview(doc.photo.id, revisionId);
      if (generation !== doc.previewGeneration || revisionId !== doc.basisId) return;
      if (ticket.previewQuality !== "EXACT") throw new Error("已保存版本预览质量不匹配。");
      trackAuxiliary(ticket, {
        photoId: doc.photo.id,
        kind: "saved",
        revisionId,
        generation,
        renderKey: ticket.renderKey,
      });
    } catch (e) {
      if (doc.previewGeneration === generation) {
        doc.previewError = String(e instanceof Error ? e.message : e);
        doc.previewState = "";
      }
    }
  }
  function onJob(job: Job) {
    const extras = auxiliary.get(job.id);
    if (extras && isTerminal(job)) {
      for (const extra of extras) {
        const doc = documents.value[extra.photoId];
        if (
          doc &&
          job.photoId === extra.photoId &&
          job.revisionId === extra.revisionId &&
          job.request.renderKey === extra.renderKey &&
          (job.request.previewQuality ?? "EXACT") === "EXACT"
        ) {
          if (job.state === "SUCCEEDED") {
            const remaining = (auxiliary.get(job.id) ?? []).filter(entry => entry !== extra);
            if (remaining.length) auxiliary.set(job.id, remaining);
            else auxiliary.delete(job.id);
          }
          const image = job.artifacts.find((a) => a.role === "PREVIEW");
          if (extra.kind === "original" && doc.originalPreviewGeneration === extra.generation) {
            doc.originalPreviewState = "";
            if (image && job.state === "SUCCEEDED") {
              doc.originalUrl = artifactUrl(image.id);
              doc.originalPreviewError = "";
            } else {
              doc.originalPreviewError = previewFailureReason(job, job.state === "CANCELLED"
                ? "原始预览任务已取消，可重新生成。" : "原始预览未生成，请重试。");
            }
          }
          if (
            extra.kind === "saved" &&
            doc.previewGeneration === extra.generation &&
            doc.basisId === extra.revisionId &&
            !doc.dirty
          ) {
            doc.previewState = "";
            if (image && job.state === "SUCCEEDED") {
              doc.previewUrl = artifactUrl(image.id);
              doc.previewQuality = "EXACT";
              doc.previewFraming = framingKey(doc.base);
              doc.previewError = "";
            } else doc.previewError = previewFailureReason(job, "预览未完成，请重试。");
          }
        }
      }
    }
    const doc = documents.value[job.photoId];
    if (!doc?.ticket || doc.ticket.jobId !== job.id) return;
    if (job.revisionId !== doc.basisId || job.request.basisRevisionId !== doc.basisId || job.request.draftHash !== doc.hash || job.request.renderKey !== doc.ticket.renderKey || (job.request.previewQuality ?? "EXACT") !== doc.ticket.previewQuality) return;
    if (
      matchesPreview(
        {
          photoId: doc.photo.id,
          basisRevisionId: doc.basisId,
          draftHash: doc.hash,
        },
        doc.ticket,
        job,
      )
    ) {
      const image = job.artifacts.find((a) => a.role === "PREVIEW");
      if (image) {
        doc.previewUrl = artifactUrl(image.id);
        doc.previewQuality = doc.ticket.previewQuality;
        doc.previewFraming = framingKey(doc.draft);
        doc.previewState = "";
        doc.previewError = "";
      } else {
        doc.previewState = "";
        doc.previewError = "任务未返回真实预览产物。";
      }
    } else if (job.state === "FAILED" || job.state === "CANCELLED") {
      doc.previewState = "";
      doc.previewError = previewFailureReason(job, "预览任务已取消。");
    } else if (!isTerminal(job))
      doc.previewState =
        job.state === "RUNNING" ? "正在生成草稿预览" : "草稿预览排队中";
  }
  async function persistAndPreview(doc: EditorDocument, generation: number, forceDraft = false) {
    const hash = await recipeHash(doc.draft);
    if (generation !== doc.previewGeneration) return;
    doc.hash = hash;
    if (!doc.dirty && !forceDraft) {
      draftStorage.clear(doc.photo.id);
      doc.previewError = "";
      await savedPreview(doc);
      return;
    }
    const faceLandmarksJobId = draftFaceJob(doc);
    const recovery: Recovery = {
      projectId: doc.photo.projectId,
      photoId: doc.photo.id,
      basisRevisionId: doc.basisId,
      draftHash: hash,
      ...snapshot(doc),
      savedAt: new Date().toISOString(),
    };
    const stored = draftStorage.current(doc.photo.id);
    if (doc.dirty && (doc.storageError || stored?.draftHash !== hash || stored?.basisRevisionId !== doc.basisId || stored.faceLandmarksJobId !== faceLandmarksJobId))
      doc.storageError = !draftStorage.write(recovery);
    const quality = ((doc.draft.detail.clarityMethod === "CLARITY_PROTECTED_V1" && doc.draft.detail.clarity > 0) || doc.draft.detail.superResolution.enabled || (doc.draft.detail.colorDenoise?.amount ?? 0) > 0 || doc.draft.advancedColor?.enabled || doc.draft.background.mode === "IMAGE") ? "EXACT" : doc.draftPreviewQuality;
    doc.requestedPreviewQuality = quality;
    const controller = new AbortController();
    controllers.set(doc.photo.id, controller);
    timers.set(
      doc.photo.id,
      setTimeout(async () => {
        if (generation !== doc.previewGeneration || doc.conflict) return;
        try {
          const ticket = await api.draft(
            doc.photo.id,
            doc.photo.version,
            doc.basisId,
            clone(doc.draft),
            hash,
            controller.signal,
            quality,
            ...(faceLandmarksJobId ? [faceLandmarksJobId] as const : []),
          );
          // A late cached ticket can refer to the same job as a newer request.
          // Ignore it; cancelling here could cancel the currently selected result.
          if (generation !== doc.previewGeneration) return;
          if (ticket.previewQuality !== quality || ticket.revisionId !== doc.basisId || ticket.draftHash !== hash) throw new Error("草稿预览身份或质量不匹配，请重试。");
          doc.ticket = ticket;
          doc.previewState = "草稿预览排队中";
          useTasks().add(ticket.jobId);
          const existing = useTasks().jobs[ticket.jobId];
          if (existing) onJob(existing);
        } catch (e) {
          if (
            generation !== doc.previewGeneration ||
            (e instanceof Error && e.name === "AbortError")
          )
            return;
          doc.previewState = "";
          doc.previewError = e instanceof Error ? e.message : String(e);
          if (e instanceof ApiError && e.status === 409) doc.conflict = true;
        }
      }, 450),
    );
  }
  function applyDraft(doc: EditorDocument, { recipe: next, faceLandmarksJobId }: DraftSnapshot) {
    invalidate(doc);
    doc.draft = next;
    doc.faceLandmarksJobId = faceLandmarksJobId;
    doc.dirty = !recipeEqual(doc.draft, doc.base);
    doc.previewState = "参数已修改，等待新预览";
    doc.previewError = "";
    void persistAndPreview(doc, doc.previewGeneration).catch(useUi().fail);
  }
  function update(mutator: (recipe: Recipe) => void, proof?: { jobId: string; isCurrent: () => boolean }) {
    const doc = active.value;
    if (!doc || !canEdit.value) return false;
    if (proof && !proof.isCurrent()) { useUi().error = faceReferenceError; return false; }
    return updateDocument(doc, mutator, proof?.jobId);
  }
  function updateDocument(doc: EditorDocument, mutator: (recipe: Recipe) => void, authorizedJobId?: string) {
    const next = clone(doc.draft);
    mutator(next);
    const error = recipeEditError(next);
    if (error) { useUi().error = error; return false; }
    normalizeEditableRecipe(next);
    if (recipeEqual(next, doc.draft)) return true;
    // Check transitions before touching history, persistence, or preview requests.
    // Loading and replaying an existing revision remains pixel-compatible.
    const geometryError = geometryTransitionError(doc.draft.geometry, next.geometry);
    if (geometryError) { useUi().error = geometryError; return false; }
    let faceLandmarksJobId: string | undefined;
    if (requiresFaceLandmarks(doc.base.geometry, next.geometry)) {
      faceLandmarksJobId = requiresFaceLandmarks(doc.draft.geometry, next.geometry)
        ? authorizedJobId : doc.faceLandmarksJobId;
      if (!validReference(faceLandmarksJobId) || !sameSource(doc.photo.id, doc.base, next)) {
        useUi().error = faceReferenceError; return false;
      }
    }
    const history = draftHistory.value[doc.photo.id] ??= { past: [], future: [] };
    history.past.push(snapshot(doc));
    if (history.past.length > 100) history.past.shift();
    history.future = [];
    applyDraft(doc, { recipe: next, faceLandmarksJobId });
    return true;
  }
  /** Commit to a frozen, clean batch target without changing the active photo. */
  function updateCleanDocument(id: string, expected: { document: EditorDocument; draft: Recipe; generation: number; basisId: string; version: number }, mutator: (recipe: Recipe) => void) {
    const doc = documents.value[id];
    if (!doc || doc !== expected.document || doc.draft !== expected.draft ||
        doc.generation !== expected.generation || doc.basisId !== expected.basisId ||
        doc.photo.version !== expected.version || doc.dirty || doc.busy || doc.conflict ||
        doc.recovery || doc.storageError || doc.draft.schemaVersion !== 2) return false;
    return updateDocument(doc, mutator);
  }
  function undoDraft() {
    const doc = active.value;
    if (!doc || !canUndoDraft.value) return;
    const history = draftHistory.value[doc.photo.id]!;
    history.future.push(snapshot(doc));
    applyDraft(doc, history.past.pop()!);
  }
  function redoDraft() {
    const doc = active.value;
    if (!doc || !canRedoDraft.value) return;
    const history = draftHistory.value[doc.photo.id]!;
    history.past.push(snapshot(doc));
    applyDraft(doc, history.future.pop()!);
  }
  function color(key: keyof ColorParams, value: number) {
    if (!Number.isFinite(value)) return;
    update((recipe) => {
      if (!recipe.colorNodes.length)
        recipe.colorNodes.push({
          id: "color-1",
          kind: "BASIC_COLOR",
          version: 1,
          enabled: true,
          params: zeroColor(),
        });
      recipe.colorNodes[0]!.enabled = true;
      recipe.colorNodes[0]!.params[key] = Math.max(
        key === "exposureEv" ? -5 : -1,
        Math.min(key === "exposureEv" ? 5 : 1, value),
      );
    });
  }
  function crop(value: Crop) {
    update((recipe) => {
      recipe.framing.crop = normalizeCrop(value);
    });
  }
  function rotate() {
    update((recipe) => {
      recipe.framing.rotateQuarterTurns =
        (recipe.framing.rotateQuarterTurns + 1) % 4;
    });
  }
  function flip(axis: "flipX" | "flipY") {
    update((recipe) => {
      recipe.framing[axis] = !recipe.framing[axis];
    });
  }
  async function saveRevision(id = useWorkspace().photoId): Promise<Revision | null> {
    const doc = documents.value[id];
    if (!doc || !doc.dirty || doc.busy || doc.conflict || doc.recovery)
      return null;
    const validationError = recipeEditError(doc.draft);
    if (validationError) { useUi().error = validationError; return null; }
    let faceLandmarksJobId;
    try { faceLandmarksJobId = draftFaceJob(doc); }
    catch (e) { reportDocumentError(doc, e); return null; }
    doc.busy = true;
    invalidate(doc);
    try {
      const result = await api.save(
        id,
        doc.photo.version,
        doc.basisId,
        clone(doc.draft),
        "调色、蒙版与构图",
        ...(faceLandmarksJobId ? [faceLandmarksJobId] as const : []),
      );
      doc.photo = result.photo;
      doc.basisId = result.revision.id;
      doc.base = clone(result.revision.recipe);
      doc.draft = clone(result.revision.recipe);
      doc.faceLandmarksJobId = undefined;
      doc.history.push(result.revision);
      clearDraftHistory(id);
      doc.dirty = false;
      doc.hash = "";
      draftStorage.clear(id);
      useWorkspace().cache(result.photo);
      useUi().notice = "已保存新版本。旧版本和历史分支均已保留。";
      if (result.photo.currentRevisionId === doc.basisId && result.photo.previewArtifactId && result.photo.previewQuality === "EXACT") {
        doc.previewUrl = artifactUrl(result.photo.previewArtifactId);
        doc.previewFraming = framingKey(doc.base);
        doc.previewQuality = doc.requestedPreviewQuality = "EXACT";
        doc.previewError = doc.previewState = "";
      } else await savedPreview(doc);
      return result.revision;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) doc.conflict = true;
      try {
        doc.hash = await recipeHash(doc.draft);
        doc.storageError = !draftStorage.write({
          projectId: doc.photo.projectId,
          photoId: id,
          basisRevisionId: doc.basisId,
          draftHash: doc.hash,
          ...snapshot(doc),
          savedAt: new Date().toISOString(),
        });
      } catch {
        doc.storageError = true;
      }
      reportDocumentError(doc, e);
      return null;
    } finally {
      doc.busy = false;
    }
  }
  // Existing buttons and history transitions keep their boolean contract.
  async function save(id = useWorkspace().photoId) {
    return (await saveRevision(id)) !== null;
  }
  async function discard(doc: EditorDocument) {
    baselineEpoch.value++;
    clearDraftHistory(doc.photo.id);
    invalidate(doc);
    doc.draft = clone(doc.base);
    doc.faceLandmarksJobId = undefined;
    doc.dirty = false;
    doc.hash = "";
    doc.recovery = undefined;
    doc.cropEditing = false;
    draftStorage.clear(doc.photo.id);
    await savedPreview(doc);
  }
  // A confirmation authorizes exactly the photo/draft shown when it opened.
  // Watch synchronously so leaving and returning cannot revive an old answer.
  async function askForDocument(doc: EditorDocument, title: string, message: string, choices: DialogChoice[]) {
    const ws = useWorkspace(), ui = useUi(), openedAt = navigation;
    let stale = false;
    const answer = ui.ask(title, message, choices), dialog = ui.dialog;
    const stop = watch(
      () => [active.value, documents.value[doc.photo.id], ws.projectId, ws.photoId, ws.mode,
        doc.draft, doc.base, doc.basisId, doc.generation, doc.photo.version,
        doc.busy, doc.conflict, doc.recovery, baselineEpoch.value],
      () => {
        stale = true;
        if (dialog && ui.dialog === dialog) {
          ui.answer("cancel");
          ui.notice = "照片或编辑状态已变化，旧确认已取消，请在当前照片重新操作。";
        }
      },
      { flush: "sync" },
    );
    try {
      const choice = await answer;
      return !stale && navigation === openedAt && active.value === doc &&
        documents.value[doc.photo.id] === doc && choices.some(item => item.id === choice)
        ? choice : "cancel";
    } finally { stop(); }
  }
  async function move(revisionId: string) {
    const doc = active.value;
    if (
      !doc ||
      doc.busy ||
      doc.conflict ||
      doc.recovery ||
      revisionId === doc.basisId
    )
      return;
    if (doc.dirty) {
      const answer = await askForDocument(doc,
        "切换历史版本",
        "当前有未保存修改。先保存会保留一个新分支；放弃草稿后再切换版本。",
        [
          { id: "save", label: "保存后切换", primary: true },
          { id: "discard", label: "放弃草稿并切换" },
          { id: "cancel", label: "取消" },
        ],
      );
      if (answer === "cancel") return;
      if (answer === "save") {
        const openedAt = navigation, ws = useWorkspace();
        const projectId = ws.projectId, mode = ws.mode;
        const saved = await saveRevision(doc.photo.id);
        // Saving may finish after navigation or a subsequent operation. It is
        // valid to finish that save, but not to continue the old history move.
        if (!saved || navigation !== openedAt || active.value !== doc ||
            ws.projectId !== projectId || ws.mode !== mode || doc.basisId !== saved.id ||
            doc.dirty || doc.busy || doc.conflict || doc.recovery) return;
      }
    }
    const target = doc.history.find(r => r.id === revisionId);
    if (target?.recipeVersion === 2) {
      const error = recipeEditError(target.recipe);
      if (error) { useUi().error = error; return; }
    }
    doc.busy = true;
    invalidate(doc);
    try {
      const { photo } = await api.move(
        doc.photo.id,
        doc.photo.version,
        revisionId,
      );
      const rev = target ?? photo.currentRevision;
      if (!rev || rev.id !== revisionId) throw new Error("历史版本数据缺失，请重新加载照片。");
      clearDraftHistory(doc.photo.id);
      doc.photo = photo;
      doc.basisId = revisionId;
      doc.base = clone(rev.recipe);
      if (rev.recipeVersion === 2) normalizeEditableRecipe(doc.base);
      doc.draft = clone(doc.base);
      doc.faceLandmarksJobId = undefined;
      doc.dirty = false;
      doc.cropEditing = false;
      doc.hash = "";
      doc.previewUrl = artifactUrl(photo.previewArtifactId);
      doc.previewQuality = photo.previewArtifactId ? photo.previewQuality : null;
      doc.previewFraming = photo.previewArtifactId ? framingKey(doc.base) : null;
      draftStorage.clear(doc.photo.id);
      useWorkspace().cache(photo);
      await savedPreview(doc);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) doc.conflict = true;
      reportDocumentError(doc, e);
    } finally {
      doc.busy = false;
    }
  }
  async function undo() {
    const doc = active.value;
    if (!doc || doc.busy || doc.recovery || doc.conflict) return;
    if (doc.dirty) {
      const answer = await askForDocument(doc,
        "撤销当前草稿",
        "未保存的调色与构图将恢复到当前正式版本。",
        [
          { id: "discard", label: "恢复正式版本", primary: true },
          { id: "cancel", label: "取消" },
        ],
      );
      if (answer === "discard") await discard(doc);
    } else {
      const parent = doc.history.find((r) => r.id === doc.basisId)?.parentId;
      if (parent) await move(parent);
    }
  }
  async function redo() {
    const doc = active.value;
    if (!doc || doc.busy || doc.recovery || doc.conflict) return;
    const children = doc.history.filter((r) => r.parentId === doc.basisId);
    if (children.length === 1) await move(children[0]!.id);
    else if (children.length > 1) {
      const answer = await askForDocument(doc,
        "选择历史分支",
        "当前版本有多个后续版本，请选择要恢复的分支。",
        [
          ...children.map((r) => ({
            id: r.id,
            label: `版本 ${r.seq} · ${r.label}`,
          })),
          { id: "cancel", label: "取消" },
        ],
      );
      if (answer !== "cancel") await move(answer);
    }
  }
  async function recover(apply: boolean) {
    const doc = active.value;
    if (!doc?.recovery || doc.busy || doc.conflict) return;
    const recovery = doc.recovery;
    if (apply) {
      const error = recipeEditError(recovery.recipe);
      if (error) { useUi().error = error; return; }
    }
    if (!apply) {
      doc.recovery = undefined;
      draftStorage.clear(doc.photo.id);
      return;
    }
    if (recovery.basisRevisionId !== doc.basisId) {
      const answer = await askForDocument(doc,
        "草稿基线已变化",
        "恢复会将旧草稿的完整调色与构图应用到当前版本之上，保存后形成新版本。当前正式历史会保留。",
        [
          { id: "apply", label: "使用这份草稿", primary: true },
          { id: "cancel", label: "取消" },
        ],
      );
      if (answer !== "apply") return;
    }
    // Check the original source before replacing it with the current baseline.
    // Legacy drafts without a reference can still restore edits that need none.
    const jobId = recovery.photoId === doc.photo.id && recovery.projectId === doc.photo.projectId &&
      sameSource(doc.photo.id, doc.base, recovery.recipe) ? recovery.faceLandmarksJobId : undefined;
    doc.recovery = undefined;
    const applied = updateDocument(doc, (recipe) =>
      Object.assign(recipe, clone(recovery.recipe), {
        source: doc.base.source,
      }),
      jobId,
    );
    if (!applied) doc.recovery = recovery;
    else if (!doc.dirty) draftStorage.clear(doc.photo.id);
  }
  async function resolveConflict() {
    const doc = active.value;
    if (!doc || doc.busy) return;
    const answer = await askForDocument(doc,
      "正式版本已在其他窗口修改",
      "重新加载最新版本后，可以保留当前草稿的完整参数，或明确放弃本机草稿。不会自动覆盖服务器版本。",
      [
        { id: "keep", label: "保留草稿并更新基线", primary: true },
        { id: "discard", label: "使用服务器版本" },
        { id: "cancel", label: "取消" },
      ],
    );
    if (answer === "cancel") return;
    const conflictError = conflictErrors.get(doc.photo.id);
    doc.busy = true;
    try {
      const [photo, history] = await Promise.all([
        api.photo(doc.photo.id),
        api.revisions(doc.photo.id),
      ]);
      if (!photo.currentRevision || photo.currentRevision.recipeVersion !== 2)
        throw new Error("当前服务器版本无法由 M1 编辑。");
      const error = recipeEditError(photo.currentRevision.recipe);
      if (error) throw new Error(error);
      normalizeEditableRecipe(photo.currentRevision.recipe);
      const base = photo.currentRevision.recipe;
      const keepFace = answer === "keep" && requiresFaceLandmarks(base.geometry, doc.draft.geometry);
      if (keepFace && (photo.id !== doc.photo.id || photo.projectId !== doc.photo.projectId ||
          !sameSource(photo.id, base, doc.draft) || !validReference(doc.faceLandmarksJobId))) {
        throw new Error(faceReferenceError);
      }
      invalidate(doc);
      doc.photo = photo;
      doc.history = history.items;
      doc.basisId = photo.currentRevision.id;
      doc.base = clone(photo.currentRevision.recipe);
      clearDraftHistory(doc.photo.id);
      doc.conflict = false;
      if (answer === "discard") await discard(doc);
      else {
        if (!keepFace) doc.faceLandmarksJobId = undefined;
        doc.draft.source = doc.base.source;
        doc.dirty = !recipeEqual(doc.draft, doc.base);
        await persistAndPreview(doc, doc.previewGeneration);
      }
      useWorkspace().cache(photo);
      // Refresh completed. Dismiss only this conflict's notification; another
      // operation may have reported a newer error while the request was pending.
      useUi().clearError(conflictError);
      conflictErrors.delete(doc.photo.id);
    } catch (e) {
      reportDocumentError(doc, e);
    } finally {
      doc.busy = false;
    }
  }
  async function batchColor(ids: string[]) {
    const source = active.value;
    if (!source || !canEdit.value || useWorkspace().mode !== "studio") return;
    const targets = [...ids], draft = clone(source.draft), projectId = useWorkspace().projectId;
    const { colorPreset } = await import("../domain/color-preset");
    const { useBatchColor } = await import("./batch-color");
    const preset = JSON.stringify(colorPreset(draft, "当前照片调色"));
    const answer = await useUi().ask("批量应用色彩调整", "将固定的调色参数应用到选中照片。已有草稿和版本冲突保留待复核；应用后请检查效果并保存。", [
      { id: "apply", label: "确认应用", primary: true }, { id: "cancel", label: "取消" },
    ]);
    if (answer !== "apply" || useWorkspace().projectId !== projectId) return;
    await useBatchColor().start(targets, preset, "CURRENT", source.photo.id);
  }
  function setPreviewQuality(quality: PreviewQuality) {
    const doc = active.value;
    if (!doc || !canEdit.value || !["FAST", "EXACT"].includes(quality) || quality === doc.draftPreviewQuality) return;
    doc.draftPreviewQuality = quality;
    invalidatePreview(doc);
    doc.previewState = "正在切换草稿预览质量";
    doc.previewError = "";
    void persistAndPreview(doc, doc.previewGeneration, true).catch(useUi().fail);
  }
  async function retryPreview(target: "original" | "result" | "all" = "all") {
    const doc = active.value;
    if (!doc || doc.conflict) return;
    const requests: Promise<void>[] = [];
    if (target !== "result") {
      // Recreate the image even when the failed URL is still present.
      // Original recovery must not cancel or invalidate a pending draft preview.
      doc.originalUrl = "";
      requests.push(originalPreview(doc));
    }
    if (target !== "original") {
      invalidatePreview(doc);
      doc.previewUrl = "";
      doc.previewQuality = null;
      doc.previewFraming = null;
      doc.previewError = "";
      doc.previewState = "正在重新生成当前结果";
      requests.push(doc.dirty || doc.requestedPreviewQuality === "FAST"
        ? persistAndPreview(doc, doc.previewGeneration, true) : savedPreview(doc));
    }
    await Promise.all(requests);
  }
  return {
    documents,
    baselineEpoch,
    active,
    loading,
    loadErrors,
    canEdit,
    init,
    open,
    update,
    updateCleanDocument,
    canUndoDraft,
    canRedoDraft,
    undoDraft,
    redoDraft,
    color,
    crop,
    rotate,
    flip,
    save,
    saveRevision,
    move,
    undo,
    redo,
    recover,
    resolveConflict,
    retryPreview,
    setPreviewQuality,
    batchColor,
  };
});
