import { computed, ref, watch } from "vue";
import { defineStore } from "pinia";
import { useEditor } from "./editor";
import { useMasks } from "./masks";
import { useWorkspace } from "./workspace";
import { localLayersError } from "../domain/mask-validation";
import { isRepairLayer, newRepairLayer, repairHasSource, repairSource, withRepairRange, withRepairSource, type RepairLayer } from "../domain/easy-repair";
import type { SelectionMask } from "../api/types";
import type { MaskPoint } from "../domain/masks";

export const useEasyRepair = defineStore("easy-repair", () => {
  const editor = useEditor(), masks = useMasks(), ws = useWorkspace();
  const active = ref(false);
  const layers = computed(() => masks.layers.filter(isRepairLayer));
  const selected = computed(() => isRepairLayer(masks.selected) ? masks.selected : undefined);
  const hasSource = computed(() => !!selected.value && repairHasSource(selected.value));
  const canAdd = computed(() => editor.canEdit && masks.layers.length < 8);
  const simple = computed(() => active.value && ws.mode === "creative" && !!selected.value);
  function enter() {
    masks.finishEditing();
    active.value = true;
    if (!selected.value && layers.value[0]) masks.selectedId = layers.value[0].id;
  }
  function leave() {
    if (selected.value) masks.finishEditing();
    active.value = false;
  }
  function replace(next: RepairLayer): boolean {
    if (!editor.canEdit || selected.value?.id !== next.id) return false;
    const proposed = masks.layers.map(layer => layer.id === next.id ? next : layer);
    const error = localLayersError(proposed);
    if (error) { masks.message = error; return false; }
    return editor.update(recipe => { recipe.localAdjustments = proposed; });
  }
  function start() {
    if (!editor.canEdit) return;
    if (!canAdd.value) { masks.message = "最多8个局部调整，请删除不需要的区域后再新建修补。"; return; }
    const layer = newRepairLayer("repair-" + crypto.randomUUID());
    if (!editor.update(recipe => { recipe.localAdjustments.push(layer); })) return;
    masks.select(layer.id); masks.tool = "draw";
    masks.message = "先拖出小椭圆框住瑕疵；尚未取样，不会改变照片。";
  }
  function select(id: string) {
    if (!layers.value.some(layer => layer.id === id)) return;
    masks.select(id);
    masks.message = "正在修改这一处修补；拖动椭圆改范围，拖动取样点换纹理。";
  }
  function draw() {
    if (!selected.value || !editor.canEdit) return;
    masks.locate(); masks.sampling = false; masks.tool = "draw";
    masks.message = "拖出小椭圆框住瑕疵；已有取样位置会保持不动。";
  }
  function sample() {
    if (!selected.value || !editor.canEdit) return;
    masks.locate(); masks.tool = "transform"; masks.sampling = true;
    masks.message = "点击一处干净纹理，也可拖动取样点；松手写入草稿，Esc 取消本次操作。";
  }
  function setSource(point: MaskPoint): boolean {
    if (!selected.value) return false;
    const next = withRepairSource(selected.value, point);
    if (!next || !replace(next)) return false;
    masks.sampling = false; masks.tool = "transform";
    masks.message = "取样点已更新；点击查看修补结果，检查纹理是否自然。";
    return true;
  }
  function setRange(mask: SelectionMask): boolean {
    if (!selected.value) return false;
    const hadSource = repairHasSource(selected.value), oldSource = repairSource(selected.value);
    const next = withRepairRange(selected.value, mask);
    if (!next || !replace(next)) return false;
    const newSource = repairSource(next);
    masks.tool = "transform";
    masks.sampling = !hadSource;
    const clamped = hadSource && (Math.abs(oldSource.x - newSource.x) > 1e-9 || Math.abs(oldSource.y - newSource.y) > 1e-9);
    masks.message = hadSource ? (clamped ? "范围已更新；为避免越出照片，取样点已移至最近的可用位置，请检查。" : "范围已更新，干净取样点保持原位。") : "范围已圈好，请点击一处干净纹理取样。";
    return true;
  }
  function amount(value: number) {
    if (!selected.value || !Number.isFinite(value) || value < 0 || value > 1) return;
    replace({ ...selected.value, params: { ...selected.value.params, amount: value } });
  }
  function method(value: string) {
    if (!selected.value || !["CLONE", "TEXTURE_V1", "BOUNDARY_V1", "TEXTURE_V2", "BOUNDARY_V2"].includes(value)) return;
    const params = { ...selected.value.params };
    if (value === "CLONE") delete params.method;
    else params.method = value as "TEXTURE_V1" | "BOUNDARY_V1" | "TEXTURE_V2" | "BOUNDARY_V2";
    replace({ ...selected.value, params });
  }
  function view() { if (selected.value) masks.finishEditing(); }
  function remove() {
    const id = selected.value?.id;
    if (!id || !editor.canEdit) return;
    masks.removeById(id);
    masks.editing = false; masks.sampling = false;
    masks.selectedId = layers.value[0]?.id ?? "";
    masks.message = "已删除这处修补，可撤销恢复。";
  }
  watch(() => [ws.photoId, ws.mode, editor.active?.basisId, editor.canEdit], () => {
    if (selected.value) masks.sampling = false;
  }, { flush: "sync" });
  return { active, simple, layers, selected, hasSource, canAdd, enter, leave, start, select, draw, sample, setSource, setRange, amount, method, view, remove };
});
