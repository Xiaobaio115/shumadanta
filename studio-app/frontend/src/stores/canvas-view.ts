import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { storage } from "../domain/storage";
import { useWorkspace } from "./workspace";

export const canvasBackdrops = [
  { value: "checker", label: "棋盘格" },
  { value: "white", label: "白底" },
  { value: "gray", label: "中灰" },
  { value: "black", label: "黑底" },
] as const;
export type CanvasBackdrop = typeof canvasBackdrops[number]["value"];
export const inspectionViews = [
  { value: "overlay", label: "橙色叠加", legend: "橙色为选区" },
  { value: "matte", label: "黑白蒙版", legend: "白色保留 · 黑色透明 · 灰色半透明" },
  { value: "partial", label: "半透明标记", legend: "橙色为半透明 · 白色保留 · 黑色透明" },
  { value: "on-white", label: "白底检查", legend: "原图主体 · 白底检查" },
  { value: "on-gray", label: "中灰底检查", legend: "原图主体 · 中灰底检查" },
  { value: "on-black", label: "黑底检查", legend: "原图主体 · 黑底检查" },
] as const;
export type AlphaInspection = typeof inspectionViews[number]["value"];
function validAlphaInspection(value: unknown): value is AlphaInspection {
  return inspectionViews.some(view => view.value === value);
}
function valid(value: unknown): value is CanvasBackdrop {
  return canvasBackdrops.some(option => option.value === value);
}

// Viewing preferences belong to the workspace, never to the image recipe.
export const useCanvasView = defineStore("canvas-view", () => {
  const saved = storage.read<unknown>("canvas-backdrop", "checker");
  const studioBackdrop = ref<CanvasBackdrop>(valid(saved) ? saved : "checker");
  const savedAlpha = storage.read<unknown>("alpha-inspection", "overlay");
  const studioAlphaInspection = ref<AlphaInspection>(validAlphaInspection(savedAlpha) ? savedAlpha : "overlay");
  const savedBrush = storage.read<unknown>("brush-inspection", "overlay");
  const studioBrushInspection = ref<AlphaInspection>(validAlphaInspection(savedBrush) ? savedBrush : "overlay");
  const ws = useWorkspace();
  const brushInspection = computed(() => ws.mode === "studio" ? studioBrushInspection.value : "overlay");
  const brushView = computed(() => inspectionViews.find(view => view.value === brushInspection.value)!);
  function setBrushInspection(value: unknown) {
    if (ws.mode !== "studio" || !validAlphaInspection(value)) return;
    studioBrushInspection.value = value;
    storage.write("brush-inspection", value);
  }
  const alphaInspection = computed(() => ws.mode === "studio" ? studioAlphaInspection.value : "overlay");
  const inspectionView = computed(() => inspectionViews.find(view => view.value === alphaInspection.value)!);
  const backdrop = computed(() => ws.mode === "studio" ? studioBackdrop.value : "checker");
  function setBackdrop(value: unknown) {
    if (!valid(value)) return;
    studioBackdrop.value = value;
    storage.write("canvas-backdrop", value);
  }
  function setAlphaInspection(value: unknown) {
    if (!validAlphaInspection(value)) return;
    studioAlphaInspection.value = value;
    storage.write("alpha-inspection", value);
  }
  return { brushInspection, brushView, setBrushInspection, studioBackdrop, backdrop, setBackdrop, studioAlphaInspection, alphaInspection, inspectionView, setAlphaInspection };
});
