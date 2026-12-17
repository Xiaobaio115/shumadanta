import { computed, onScopeDispose, ref, watch } from "vue";
import { defineStore } from "pinia";
import { api } from "../api/client";
import type { BackgroundSource } from "../api/types";
import { useEditor } from "./editor";
import { useWorkspace } from "./workspace";
import { useMasks } from "./masks";

export const useImageBackground = defineStore("image-background", () => {
  const sources = ref<BackgroundSource[]>([]), loading = ref(false), importing = ref(false), message = ref("");
  const editor = useEditor(), workspace = useWorkspace(), masks = useMasks();
  let sequence = 0, importSequence = 0, feedbackSequence = 0;
  let wakePoll: (() => void) | undefined;
  const ready = computed(() => workspace.capabilities?.tools.some(t => t.toolId === "IMAGE_BACKGROUND" && t.availability === "READY") ?? false);

  function cancelPending() {
    importSequence++; feedbackSequence++;
    wakePoll?.();
    if (importing.value) message.value = "已停止自动替换，未替换背景；已导入的图片可在项目中查看。";
    importing.value = false;
  }
  watch(() => workspace.projectId, () => {
    sequence++; sources.value = []; loading.value = false;
  }, { flush: "sync" });
  watch(() => [workspace.projectId, workspace.photoId, workspace.mode, editor.active,
    editor.active?.draft, editor.active?.basisId, editor.baselineEpoch, editor.canEdit,
    masks.selectedId, ready.value], () => {
    if (!importing.value) message.value = "";
    cancelPending();
  }, { flush: "sync" });
  onScopeDispose(() => { cancelPending(); sequence++; });

  async function refresh() {
    const project = workspace.projectId, request = ++sequence, feedback = feedbackSequence;
    sources.value = []; if (!project) { loading.value = false; return; }
    loading.value = true;
    const current = () => request === sequence && workspace.projectId === project;
    try { const result = await api.backgroundSources(project); if (current()) sources.value = result.items; }
    catch (e) { if (current() && feedback === feedbackSequence) message.value = e instanceof Error ? e.message : "无法读取背景图片。"; }
    finally { if (current()) loading.value = false; }
  }
  function select(source: BackgroundSource, foregroundMaskId: string) {
    // A selection supersedes pending imports even when the draft stays unchanged.
    cancelPending();
    if (!ready.value || !editor.canEdit) { message.value = "背景处理服务尚未就绪。"; return; }
    if (editor.active?.photo.projectId !== workspace.projectId || !sources.value.some(s => s.blobId === source.blobId)) {
      message.value = "背景素材已变化，请刷新后选择。"; return;
    }
    if (!editor.active?.draft.localAdjustments.some(l => l.id === foregroundMaskId)) { message.value = "请先选择要保留的主体区域。"; return; }
    masks.background({ mode: "IMAGE", foregroundMaskId, backgroundBlobId: source.blobId, positionX: .5, positionY: .5 });
    message.value = masks.message || "背景已进入草稿，正在更新预览。";
  }
  function position(key: "positionX" | "positionY", value: number) {
    const current = editor.active?.draft.background;
    if (ready.value && current?.mode === "IMAGE") masks.background({ ...current, [key]: value });
  }
  function pollDelay() {
    return new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); if (wakePoll === finish) wakePoll = undefined; resolve(); };
      const timer = setTimeout(finish, 500);
      wakePoll = finish;
    });
  }
  async function importFile(file: File, foregroundMaskId: string) {
    if (importing.value || !ready.value || !editor.canEdit) return;
    feedbackSequence++;
    if (!/\.(png|jpe?g)$/i.test(file.name)) { message.value = "请选择JPEG或PNG背景图片；RAW请先导出为JPEG或PNG。"; return; }
    if (file.size > 100*1024*1024) { message.value = "背景图片不能超过100 MiB。"; return; }
    const document = editor.active, draft = document?.draft, project = workspace.projectId;
    if (!document || document.photo.projectId !== project || !draft?.localAdjustments.some(l => l.id === foregroundMaskId)) {
      message.value = "请先选择当前照片中要保留的主体区域。"; return;
    }
    const request = ++importSequence;
    importing.value = true; message.value = "正在导入并解码背景图片…";
    const unchanged = () => request === importSequence && editor.active === document && editor.active?.draft === draft && workspace.projectId === project;
    try {
      const result = await workspace.importFiles([file], "背景图片");
      if (!unchanged()) return;
      const id = result?.photoIds[0];
      if (!id) throw new Error(result?.rejected[0]?.message ?? "图片未能导入，请查看导入结果。");
      const deadline = Date.now()+300000;
      while (unchanged()) {
        const photo = await api.photo(id);
        if (!unchanged()) return;
        if (photo.importState === "FAILED") throw new Error("背景解码失败，请在任务中心查看原因。");
        if (photo.importState === "READY") break;
        if (Date.now() > deadline) throw new Error("解码仍在进行，请稍后刷新背景列表。");
        await pollDelay();
      }
      if (!unchanged()) return;
      await refresh();
      if (!unchanged()) return;
      const source = sources.value.find(s => s.photoId === id);
      if (!source) throw new Error("背景图片尚不可用，请刷新后重试。");
      // Selection invalidates import ownership; release busy state before publishing its result.
      importing.value = false;
      select(source, foregroundMaskId);
    } catch (e) { if (unchanged()) message.value = e instanceof Error ? e.message : "无法导入背景图片。"; }
    finally { if (request === importSequence) importing.value = false; }
  }
  return { sources, loading, importing, message, ready, refresh, select, position, importFile, cancelPending };
});
