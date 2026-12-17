import { computed, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import { initialCaptionPosition } from "../domain/caption-position";
import { useEditor } from "./editor";
import { useMasks } from "./masks";
import { useReshape } from "./reshape";
import { clone } from "../domain/recipe";
import { framingKey, transformOverlay, type ImageRect, type Point, type OverlayHandle, type OverlayTransform } from "../domain/overlay-transform";
import { useWorkspace } from "./workspace";
import { createOverlay, OVERLAY_LIMIT } from "../domain/creative";
import type { Overlay, StickerShape } from "../api/types";
export const overlayName = (l: Overlay) => l.kind === "TEXT" ? l.text : ({ STAR: "星形", HEART: "爱心", CIRCLE: "圆形", RING: "圆环" }[l.shape]);
export const useOverlays = defineStore("overlays", () => {
  const editor = useEditor(), ws = useWorkspace(), masks = useMasks(), reshape = useReshape(), selectedId = ref("");
  const viewRequest = ref(0);
  const editing = ref(false), pending = shallowRef<Overlay | null>(null);
  let gesture: { photoId: string; generation: number; id: string; layer: Overlay; handle: OverlayHandle; start: Point; rect: ImageRect } | null = null;
  const layers = computed(() => editor.active?.draft.overlays ?? []), selected = computed(() => layers.value.find(l => l.id === selectedId.value));
  const index = computed(() => layers.value.findIndex(l => l.id === selectedId.value));
  watch(() => [ws.photoId, ...layers.value.map(l => l.id)], () => { if (!selected.value) selectedId.value = layers.value[0]?.id ?? ""; }, { flush: "sync", immediate: true });
  watch(() => [ws.photoId, ws.mode, editor.active?.basisId, editor.canEdit], () => { finish(); }, { flush: "sync" });
  watch(() => [selected.value?.id, selected.value?.enabled, masks.editing, reshape.editing, editor.active?.cropEditing], () => {
    cancelTransform();
    if (!selected.value?.enabled || masks.editing || reshape.editing || editor.active?.cropEditing) editing.value = false;
  }, { flush: "sync" });
  watch(() => [editor.active?.generation, JSON.stringify(editor.active?.draft)], cancelTransform, { flush: "sync" });
  function start() {
    if (!selected.value?.enabled || !editor.canEdit || !editor.active) return;
    cancelTransform(); masks.editing = false; reshape.finish(); editor.active.cropEditing = false; editing.value = true; viewRequest.value++;
  }
  function cancelTransform() { gesture = null; pending.value = null; }
  function finish() { cancelTransform(); editing.value = false; }
  function beginTransform(handle: OverlayHandle, start: Point, rect: ImageRect) {
    const doc = editor.active, layer = selected.value;
    if (!editing.value || !editor.canEdit || !doc || !layer?.enabled || doc.previewFraming !== framingKey(doc.draft) || rect.width <= 0 || rect.height <= 0) return false;
    gesture = { photoId: doc.photo.id, generation: doc.generation, id: layer.id, layer: clone(layer), handle, start, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } };
    pending.value = clone(layer); return true;
  }
  function moveTransform(point: Point) {
    if (!gesture) return;
    pending.value = { ...gesture.layer, ...transformOverlay(gesture.layer, gesture.handle, gesture.start, point, gesture.rect) };
  }
  function commitTransform(point: Point) {
    moveTransform(point);
    const g = gesture, next = pending.value, doc = editor.active;
    cancelTransform();
    if (!g || !next || !editing.value || !editor.canEdit || !selected.value?.enabled || selectedId.value !== g.id || doc?.photo.id !== g.photoId || doc.generation !== g.generation) return false;
    const transform: OverlayTransform = { x: next.x, y: next.y, size: next.size, rotation: next.rotation };
    return editor.update(r => { const layer = r.overlays.find(l => l.id === g.id); if (layer) Object.assign(layer, transform); });
  }
  function add(shape?: StickerShape) {
    const doc = editor.active;
    if (!editor.canEdit || !doc || layers.value.length >= OVERLAY_LIMIT) return;
    const layer = createOverlay(shape);
    if (ws.mode === "creative" && layer.kind === "TEXT") {
      const position = initialCaptionPosition(doc.photo, doc.draft, layer);
      if (position) Object.assign(layer, position);
    }
    if (editor.update(r => r.overlays.push(layer))) selectedId.value = layer.id;
  }
  function change(mutator: (layer: Overlay) => void) { const id = selectedId.value; return editor.update(r => { const layer = r.overlays.find(l => l.id === id); if (layer) mutator(layer); }); }
  function remove() { const id = selectedId.value; editor.update(r => { r.overlays = r.overlays.filter(l => l.id !== id); }); }
  function reorder(delta: -1 | 1) { const i = index.value, to = i + delta; if (i < 0 || to < 0 || to >= layers.value.length) return; editor.update(r => { const [layer] = r.overlays.splice(i, 1); r.overlays.splice(to, 0, layer!); }); }
  return { viewRequest, editing, pending, start, finish, beginTransform, moveTransform, commitTransform, cancelTransform, layers, selectedId, selected, index, add, change, remove, reorder };
});
