import { computed, ref, watch } from "vue";
import { defineStore } from "pinia";
import { useEditor } from "./editor";
import { useMasks } from "./masks";
import { useFaceDetection } from "./face-detection";
import { EYESHADOW_COLORS, isEyeshadowLayer, eyeshadowLayers } from "../domain/eyeshadow-makeup";
import { creativeLocalError } from "../domain/creative";
import { keepBackground, localLayersError, MASK_LIMITS } from "../domain/mask-validation";

export const useEyeshadowMakeup = defineStore("eyeshadow-makeup", () => {
  const editor = useEditor(), masks = useMasks(), faces = useFaceDetection();
  const applying = ref(false), error = ref(""), message = ref("");
  const chosenColor = ref<string>(EYESHADOW_COLORS[0].color), chosenAmount = ref(.25);
  const layers = computed(() => editor.active?.draft.localAdjustments.filter(isEyeshadowLayer) ?? []);
  const color = computed(() => layers.value[0]?.params.color ?? chosenColor.value);
  const amount = computed(() => layers.value[0]?.params.amount ?? chosenAmount.value);
  const preserveLuminance = computed(() => layers.value.every(l => l.params.preserveLuminance));
  const mixed = computed(() => layers.value.some(l => l.params.color !== color.value || l.params.amount !== amount.value));
  const inactive = computed(() => layers.value.some(l => !l.enabled));
  const busy = computed(() => applying.value || faces.finePreparing || faces.beautifying);
  function showResult() {
    faces.finishReview(); masks.editing = false; masks.sampling = false; masks.showOverlay = false;
    if (layers.value.length && !layers.value.some(l => l.id === masks.selectedId)) masks.selectedId = layers.value[0]!.id;
  }
  function change(nextColor: string, nextAmount: number) {
    if (busy.value || !editor.canEdit) return false;
    const problem = creativeLocalError("LOCAL_TINT", { color: nextColor, amount: nextAmount, preserveLuminance: true });
    if (problem) { error.value = problem; return false; }
    chosenColor.value = nextColor.toUpperCase(); chosenAmount.value = nextAmount; error.value = "";
    if (!layers.value.length) return true;
    if (!layers.value.every(l => l.params.color === chosenColor.value && l.params.amount === nextAmount)) {
      if (!editor.update(recipe => {
        for (const layer of recipe.localAdjustments.filter(isEyeshadowLayer)) {
          layer.params.color = chosenColor.value; layer.params.amount = nextAmount;
        }
      })) return false;
    }
    showResult(); message.value = "眼影已实时更新；保留已调整的轮廓、启用状态和亮度设置。";
    return true;
  }
  async function apply() {
    if (busy.value || !editor.canEdit || !editor.active) return false;
    if (layers.value.length) return change(color.value, amount.value);
    if (!faces.fineAvailable) { error.value = "精细人脸定位不可用，请检查本机模型与处理服务。"; return false; }
    const doc = editor.active, draft = doc.draft;
    applying.value = true; error.value = ""; message.value = "";
    try {
      const prepared = await faces.prepareFineDetection();
      if (!prepared || !prepared.isCurrent() || editor.active !== doc) {
        if (editor.active === doc) error.value = faces.error || "定位已停止，请重新选择眼影。";
        return false;
      }
      if (doc.draft !== draft) { error.value = "定位期间草稿已变化，请重新选择眼影。"; return false; }
      const result = prepared.detection;
      if (!result.faces.length) { message.value = "没有可用的人脸轮廓，可展开手动妆发绘制眼睑。"; return false; }
      const room = MASK_LIMITS.layers - draft.localAdjustments.length;
      if (result.faces.length * 2 > room) {
        error.value = `每张人脸需要左右眼影两层；当前需 ${result.faces.length * 2} 层，仅剩 ${room} 层。请删除不需要的蒙版或手动处理。`;
        return false;
      }
      const additions = result.faces.flatMap(face => eyeshadowLayers(face, color.value, amount.value));
      const problem = localLayersError([...draft.localAdjustments, ...additions]);
      if (problem) { error.value = problem; return false; }
      if (!prepared.isCurrent() || doc.draft !== draft || !editor.update(recipe => { recipe.localAdjustments.push(...additions); })) return false;
      showResult(); masks.selectedId = additions[0]!.id;
      message.value = `已为 ${result.faces.length} 张人脸生成左右眼影选区，已实时试色；撤销一次可全部撤回。` +
        ((result.skippedFaces || result.truncated) ? "部分人脸未完成精细定位，请逐一检查。" : "");
      return true;
    } catch (e) {
      if (editor.active === doc) error.value = e instanceof Error ? e.message : "眼睑定位失败，请重试。";
      return false;
    } finally { applying.value = false; }
  }
  function configure(value: boolean) {
    if (busy.value || !editor.canEdit || !layers.value.length || typeof value !== "boolean") return false;
    const success = editor.update(recipe => {
      for (const layer of recipe.localAdjustments.filter(isEyeshadowLayer)) layer.params.preserveLuminance = value;
    });
    if (success) { error.value = ""; showResult(); }
    return success;
  }
  function remove() {
    if (busy.value || !editor.canEdit || !layers.value.length) return false;
    const ids = new Set<string>(layers.value.map(l => l.id));
    if (!editor.update(recipe => {
      recipe.localAdjustments = recipe.localAdjustments.filter(l => !ids.has(l.id));
      if (recipe.background?.foregroundMaskId && ids.has(recipe.background.foregroundMaskId)) recipe.background = keepBackground();
    })) return false;
    message.value = "已移除自动眼影，可撤销恢复。"; error.value = "";
    return true;
  }
  function locate(id: string) { if (layers.value.some(l => l.id === id)) { faces.finishReview(); masks.select(id); } }
  // Undo/redo and recovery may restore layers without going through our actions.
  // Clear obsolete action feedback before the next action writes its own result.
  watch(() => layers.value.map(layer => layer.id).join("|"), () => {
    message.value = "";
  }, { flush: "sync" });
  watch([() => editor.active, () => editor.active?.base], () => {
    error.value = ""; message.value = ""; chosenColor.value = EYESHADOW_COLORS[0].color; chosenAmount.value = .25;
  });
  return { applying, busy, error, message, layers, color, amount, preserveLuminance, mixed, inactive, change, apply, configure, remove, locate };
});
