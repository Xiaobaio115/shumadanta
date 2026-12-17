import { computed } from "vue";
import { defineStore } from "pinia";
import { useEditor } from "./editor";
import { useMasks } from "./masks";
import { useWorkspace } from "./workspace";
import { localLayersError } from "../domain/mask-validation";
import { isPortraitDetail, newPortraitDetail, portraitDetailKind, portraitDetailLabel, withPortraitDetailColor, withPortraitDetailValue,
  type PortraitDetailKind, type PortraitDetailField, type PortraitDetailLayer } from "../domain/portrait-details";

export const usePortraitDetails = defineStore("portrait-details", () => {
  const editor = useEditor(), masks = useMasks(), ws = useWorkspace();
  const layers = computed(() => masks.layers.filter(isPortraitDetail));
  const selected = computed(() => isPortraitDetail(masks.selected) ? masks.selected : undefined);
  const kind = computed(() => portraitDetailKind(selected.value));
  const canEdit = computed(() => ws.mode === "studio" && editor.canEdit);
  const canAdd = computed(() => canEdit.value && masks.layers.length < 8);
  function start(detail: PortraitDetailKind): boolean {
    if (!canEdit.value) return false;
    if (!canAdd.value) { masks.message = "最多8个局部调整，请先删除不需要的区域。"; return false; }
    masks.finishEditing();
    const layer = newPortraitDetail(detail, crypto.randomUUID());
    const error = localLayersError([...masks.layers, layer]);
    if (error) { masks.message = error; return false; }
    if (!editor.update(recipe => { recipe.localAdjustments.push(layer); })) return false;
    masks.brush = { radius: detail === "blush" ? .035 : .008, hardness: detail === "blush" ? .05 : .55, opacity: 1 };
    masks.select(layer.id);
    masks.message = "已新建" + portraitDetailLabel(layer) + "空白画笔，请在照片上手工涂选；尚未涂选时不改变画面。";
    return true;
  }
  function select(id: string): boolean {
    if (!canEdit.value || !layers.value.some(layer => layer.id === id)) return false;
    masks.finishEditing(); masks.select(id);
    return true;
  }
  function replace(next: PortraitDetailLayer | null): boolean {
    if (!canEdit.value || !next || selected.value?.id !== next.id) return false;
    const proposed = masks.layers.map(layer => layer.id === next.id ? next : layer);
    const error = localLayersError(proposed);
    if (error) { masks.message = error; return false; }
    return editor.update(recipe => { recipe.localAdjustments = proposed; });
  }
  function setValue(key: PortraitDetailField, value: number): boolean {
    return !!selected.value && replace(withPortraitDetailValue(selected.value, key, value));
  }
  function setColor(color: string): boolean {
    return !!selected.value && replace(withPortraitDetailColor(selected.value, color));
  }
  function editRange() {
    if (canEdit.value && selected.value) masks.locate();
  }
  function view() {
    if (canEdit.value && selected.value) masks.finishEditing();
  }
  function remove() {
    if (!canEdit.value || !selected.value) return;
    masks.removeById(selected.value.id); masks.editing = false;
    masks.message = "已删除人像细节区域，可撤销恢复。";
  }
  return { layers, selected, kind, canEdit, canAdd, start, select, setValue, setColor, editRange, view, remove };
});
