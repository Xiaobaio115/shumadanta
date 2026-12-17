import { computed, ref, watch } from "vue";
import { defineStore } from "pinia";
import { useEditor } from "./editor";
import { useUi } from "./ui";
import { useMasks } from "./masks";
import { useWorkspace } from "./workspace";
import { clampVector, geometryError, RESHAPE_LIMIT } from "../domain/reshape";
import type { ManualControlPoint } from "../api/types";
export const useReshape = defineStore("reshape", () => {
  const editor = useEditor(), masks = useMasks(), ws = useWorkspace();
  const editing = ref(false), selectedId = ref(""), message = ref("");
  const defaults = ref({ radius: .2, strength: 0 });
  const points = computed(() => editor.active?.draft.geometry?.manualControlPoints ?? []);
  const selected = computed(() => points.value.find(p => p.id === selectedId.value));
  const radius = computed(() => selected.value?.radius ?? defaults.value.radius);
  const strength = computed(() => selected.value?.strength ?? defaults.value.strength);
  watch(() => [ws.photoId, ws.mode, editor.active?.basisId, editor.canEdit], () => { editing.value = false; message.value = ""; }, { flush: "sync" });
  watch(() => ws.photoId, () => { selectedId.value = points.value[0]?.id ?? ""; defaults.value = { radius: .2, strength: 0 }; }, { flush: "sync" });
  watch(() => points.value.map(p => p.id), () => {
    if (!selected.value) selectedId.value = points.value[0]?.id ?? "";
  }, { flush: "sync", immediate: true });
  watch(() => [masks.editing, editor.active?.cropEditing], () => {
    if (masks.editing || editor.active?.cropEditing) editing.value = false;
  }, { flush: "sync" });
  function start() {
    if (!editor.canEdit || !editor.active?.originalUrl) return;
    masks.editing = false; editor.active.cropEditing = false; editing.value = true; message.value = "";
  }
  function finish() { editing.value = false; }
  function select(id: string) { if (points.value.some(p => p.id === id)) { selectedId.value = id; message.value = ""; } }
  function add() {
    if (!editor.canEdit) return;
    if (points.value.length >= RESHAPE_LIMIT) { message.value = "最多16个控制点，请先删除不需要的点。"; return; }
    defaults.value = { radius: radius.value, strength: strength.value };
    selectedId.value = ""; start();
  }
  function commit(point: ManualControlPoint): boolean {
    if (!editor.canEdit) return false;
    const exists = points.value.some(p => p.id === point.id);
    const proposed = exists ? points.value.map(p => p.id === point.id ? point : p) : [...points.value, point];
    const error = geometryError({ targets: [], manualControlPoints: proposed });
    if (error) { message.value = error; return false; }
    if (!editor.update(r => { r.geometry.manualControlPoints = proposed; })) { message.value = useUi().error; return false; }
    selectedId.value = point.id; message.value = ""; return true;
  }
  function parameter(key: "radius" | "strength", value: number) {
    const min = key === "radius" ? .02 : 0, max = key === "radius" ? .5 : 1;
    if (!Number.isFinite(value) || value < min || value > max) { message.value = key === "radius" ? "液化范围须为2–50%。" : "液化强度须为0–100%。"; return; }
    if (selected.value) {
      const next = { ...selected.value, [key]: value };
      if (key === "radius") Object.assign(next, clampVector(next.dx, next.dy, value));
      if (!commit(next)) return;
    } else if (!editor.canEdit) return;
    defaults.value[key] = value; message.value = "";
  }
  function enabled(value: boolean) { if (selected.value) commit({ ...selected.value, enabled: value }); }
  function remove() {
    if (!selected.value || !editor.canEdit) return;
    const id = selectedId.value;
    if (editor.update(r => { r.geometry.manualControlPoints = r.geometry.manualControlPoints.filter(p => p.id !== id); })) message.value = "";
  }
  function clear() {
    if (!editor.canEdit) return;
    if (editor.update(r => { r.geometry.manualControlPoints = []; })) { selectedId.value = ""; message.value = ""; }
  }
  return { editing, selectedId, selected, points, radius, strength, message, start, finish, select, add, commit, parameter, enabled, remove, clear };
});
