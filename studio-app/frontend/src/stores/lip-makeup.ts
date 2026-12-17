import { computed, ref, watch } from "vue";
import { defineStore } from "pinia";
import { useEditor } from "./editor";
import { useMasks } from "./masks";
import { useFaceDetection } from "./face-detection";
import { isLipLayer, lipLayers } from "../domain/lip-makeup";
import { creativeLocalError } from "../domain/creative";
import { keepBackground, localLayersError } from "../domain/mask-validation";

export const useLipMakeup = defineStore("lip-makeup", () => {
  const editor = useEditor(), masks = useMasks(), faces = useFaceDetection();
  const applying = ref(false), error = ref(""), message = ref("");
  const chosenColor = ref("#BA405B"), chosenAmount = ref(.35);
  const layers = computed(() => editor.active?.draft.localAdjustments.filter(isLipLayer) ?? []);
  const color = computed(() => layers.value[0]?.params.color ?? chosenColor.value);
  const amount = computed(() => layers.value[0]?.params.amount ?? chosenAmount.value);
  const mixed = computed(() => layers.value.some(l => l.params.color !== color.value || l.params.amount !== amount.value));
  const busy = computed(() => applying.value || faces.finePreparing || faces.beautifying);
  function change(nextColor: string, nextAmount: number) {
    if (busy.value || !editor.canEdit) return false;
    const problem = creativeLocalError("LOCAL_TINT", { color: nextColor, amount: nextAmount, preserveLuminance: true });
    if (problem) { error.value = problem; return false; }
    chosenColor.value = nextColor.toUpperCase(); chosenAmount.value = nextAmount;
    error.value = "";
    if (!layers.value.length) return true;
    const ok = editor.update(recipe => {
      for (const layer of recipe.localAdjustments.filter(isLipLayer)) {
        layer.params.color = chosenColor.value; layer.params.amount = nextAmount;
      }
    });
    if (ok) message.value = "唇色已实时更新；保留已调整的轮廓、启用状态和亮度设置。";
    return ok;
  }
  async function apply() {
    if (busy.value || !editor.canEdit) return false;
    if (layers.value.length) return change(color.value, amount.value);
    if (!faces.fineAvailable) { error.value = "精细人脸定位不可用，请检查本机模型与处理服务。"; return false; }
    const doc = editor.active!, draft = doc.draft;
    applying.value = true; error.value = ""; message.value = "";
    try {
      const prepared = await faces.prepareFineDetection();
      if (!prepared || !prepared.isCurrent() || editor.active !== doc) {
        if (editor.active === doc) error.value = faces.error || "定位已停止，请重新选择唇色。";
        return false;
      }
      if (doc.draft !== draft) { error.value = "定位期间草稿已变化，请重新选择唇色。"; return false; }
      const result = prepared.detection;
      if (!result.faces.length) { message.value = "没有可用的人脸轮廓，可展开手动妆发绘制唇部。"; return false; }
      const room = 8 - draft.localAdjustments.length;
      if (result.faces.length * 2 > room) {
        error.value = `每张人脸需要上、下唇两层；当前需 ${result.faces.length * 2} 层，仅剩 ${room} 层。请删除不需要的蒙版或手动处理。`;
        return false;
      }
      const additions = result.faces.flatMap(face => lipLayers(face, color.value, amount.value));
      const problem = localLayersError([...draft.localAdjustments, ...additions]);
      if (problem) { error.value = problem; return false; }
      if (!prepared.isCurrent() || doc.draft !== draft || !editor.update(recipe => { recipe.localAdjustments.push(...additions); })) return false;
      faces.finishReview(); masks.editing = false; masks.showOverlay = false; masks.selectedId = additions[0]!.id;
      message.value = `已为 ${result.faces.length} 张人脸生成上、下唇选区，已实时试色；撤销一次可全部撤回。` +
        ((result.skippedFaces || result.truncated) ? "部分人脸未完成精细定位，请逐一检查。" : "");
      return true;
    } catch (e) {
      if (editor.active === doc) error.value = e instanceof Error ? e.message : "唇部定位失败，请重试。";
      return false;
    } finally { applying.value = false; }
  }
  function remove() {
    if (busy.value || !editor.canEdit || !layers.value.length) return;
    const ids = new Set(layers.value.map(l => l.id));
    editor.update(recipe => {
      recipe.localAdjustments = recipe.localAdjustments.filter(l => !ids.has(l.id));
      if (recipe.background?.foregroundMaskId && ids.has(recipe.background.foregroundMaskId)) recipe.background = keepBackground();
    });
    message.value = "已移除自动唇色，可撤销恢复。"; error.value = "";
  }
  function locate(id: string) { faces.finishReview(); masks.select(id); }
  watch([() => editor.active, () => editor.active?.base], () => { error.value = ""; message.value = ""; chosenColor.value = "#BA405B"; chosenAmount.value = .35; });
  return { applying, busy, error, message, layers, color, amount, mixed, change, apply, remove, locate };
});
