import { computed, ref, watch } from "vue";
import { defineStore } from "pinia";
import { api } from "../api/client";
import { useEditor } from "./editor";
import { useMasks } from "./masks";
import { useWorkspace } from "./workspace";
import { HAIR_COLORS, HAIR_LAYER_ID, hairLayer, isHairLayer } from "../domain/hair-makeup";
import { creativeLocalError } from "../domain/creative";
import { keepBackground, localLayersError } from "../domain/mask-validation";

export const useHairMakeup = defineStore("hair-makeup", () => {
  const editor = useEditor(), masks = useMasks(), workspace = useWorkspace();
  const error = ref(""), checking = ref(false);
  const layer = computed(() => editor.active?.draft.localAdjustments.find(isHairLayer));
  const available = computed(() => workspace.capabilities?.tools.some(t => t.toolId === "SUBJECT_SEGMENT" && t.availability === "READY") ?? false);
  const color = computed(() => layer.value?.params.color ?? HAIR_COLORS[0].color);
  const amount = computed(() => layer.value?.params.amount ?? .45);
  const previewError = computed(() => {
    if (!layer.value) return "";
    const value = editor.active?.previewError ?? "";
    return value === "SUBJECT_NOT_FOUND" ? "未识别到足够的头发区域，请换一张头发清晰可见的照片，或移除自动发色。" : value;
  });
  async function refreshCapability() {
    if (checking.value) return;
    checking.value = true;
    try { workspace.capabilities = await api.capabilities(); }
    catch { error.value = "本机处理服务暂不可用，请稍后重试。"; }
    finally { checking.value = false; }
  }
  function showResult() {
    masks.selectedId = HAIR_LAYER_ID;
    masks.editing = false; masks.sampling = false; masks.showOverlay = false;
  }
  function change(nextColor: string, nextAmount: number) {
    if (!editor.canEdit || !editor.active) return false;
    const problem = creativeLocalError("LOCAL_TINT", { color: nextColor, amount: nextAmount, preserveLuminance: true });
    if (problem) { error.value = problem; return false; }
    const existing = layer.value;
    if (existing) {
      // Keep manual edge, visibility and luminance settings; changing a swatch
      // never silently broadens the semantic selection or re-enables a layer.
      if (existing.mask.inverted || existing.mask.classes.length !== 1 || existing.mask.classes[0] !== "HAIR") {
        error.value = "自动发色选区已改变，请先移除该层，再重新试色。"; return false;
      }
      error.value = "";
      if (existing.params.color === nextColor.toUpperCase() && existing.params.amount === nextAmount) { showResult(); return true; }
      const success = editor.update(r => { const l = r.localAdjustments.find(isHairLayer)!; l.params.color = nextColor.toUpperCase(); l.params.amount = nextAmount; });
      if (success) showResult();
      return success;
    }
    if (!available.value) { error.value = "本机头发识别暂不可用，请重新检查服务。"; return false; }
    const additions = [...editor.active.draft.localAdjustments, hairLayer(nextColor, nextAmount)];
    const validation = localLayersError(additions);
    if (validation) { error.value = validation; return false; }
    if (!editor.update(r => { r.localAdjustments = additions; })) return false;
    showResult();
    error.value = ""; return true;
  }
  function configure(settings: { feather?: number; preserveLuminance?: boolean; enabled?: boolean }) {
    if (!editor.canEdit || !layer.value) return false;
    if (settings.feather !== undefined && (!Number.isFinite(settings.feather) || settings.feather < 0 || settings.feather > .05)) {
      error.value = "边缘柔化须在0–5%之间。"; return false;
    }
    error.value = "";
    const success = editor.update(r => {
      const l = r.localAdjustments.find(isHairLayer)!;
      if (settings.feather !== undefined) l.mask.feather = settings.feather;
      if (settings.preserveLuminance !== undefined) l.params.preserveLuminance = settings.preserveLuminance;
      if (settings.enabled !== undefined) l.enabled = settings.enabled;
    });
    if (success) showResult();
    return success;
  }
  function remove() {
    if (!editor.canEdit || !layer.value) return false;
    const success = editor.update(r => {
      r.localAdjustments = r.localAdjustments.filter(l => !isHairLayer(l));
      if (r.background.foregroundMaskId === HAIR_LAYER_ID) r.background = keepBackground();
    });
    if (success) error.value = "";
    return success;
  }
  watch([() => editor.active, () => editor.active?.base], () => { error.value = ""; });
  return { layer, color, amount, available, checking, error, previewError, change, configure, remove, refreshCapability };
});
