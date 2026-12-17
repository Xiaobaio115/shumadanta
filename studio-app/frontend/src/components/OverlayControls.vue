<script setup lang="ts">
import { useEditor } from "../stores/editor";
import { useOverlays, overlayName } from "../stores/overlays";
import DraftActions from "./DraftActions.vue";
const editor = useEditor(), overlays = useOverlays();
const shapes = [{ id: "STAR", name: "星形" }, { id: "HEART", name: "爱心" }, { id: "CIRCLE", name: "圆形" }, { id: "RING", name: "圆环" }] as const;
const fields = [{ key: "x", label: "位置 X", min: 0, max: 1, step: .01 }, { key: "y", label: "位置 Y", min: 0, max: 1, step: .01 }, { key: "size", label: "图层大小", min: .05, max: 1, step: .01 }, { key: "rotation", label: "图层角度", min: -180, max: 180, step: 1 }, { key: "opacity", label: "图层透明度", min: 0, max: 1, step: .01 }] as const;
function number(key: typeof fields[number]["key"], event: Event) { overlays.change(l => { l[key] = (event.target as HTMLInputElement).valueAsNumber; }); }
function text(event: Event) { overlays.change(l => { if (l.kind === "TEXT") l.text = (event.target as HTMLTextAreaElement).value; }); }
function color(event: Event) { overlays.change(l => { l.color = (event.target as HTMLInputElement).value; }); }
</script>
<template><section aria-label="文字与内置贴纸" class="creative-parameters">
  <p class="mask-hint">位置相对最终构图，大小相对短边，角度按顺时针。列表靠后图层覆盖靠前图层。</p>
  <fieldset :disabled="!editor.canEdit"><div class="mask-actions"><button aria-label="添加文字" data-testid="overlay-add-text" :disabled="overlays.layers.length >= 16" @click="overlays.add()">添加文字</button><button v-for="shape in shapes" :key="shape.id" :aria-label="'添加' + shape.name + '贴纸'" :data-testid="'overlay-add-' + shape.id" :disabled="overlays.layers.length >= 16" @click="overlays.add(shape.id)">{{ shape.name }}</button></div>
  <div class="mask-actions overlay-capacity-row"><p class="mask-hint" data-testid="overlay-capacity">{{ overlays.layers.length }}/16 个文字与贴纸图层</p><button v-if="overlays.selected" data-testid="overlay-canvas-start" :disabled="!overlays.selected.enabled" :aria-pressed="overlays.editing" @click="overlays.start">画布调整</button></div>
  <div class="mask-list" data-testid="overlay-list" aria-label="文字与贴纸列表"><button v-for="(layer,i) in overlays.layers" :key="layer.id" :aria-pressed="overlays.selectedId === layer.id" @click="overlays.selectedId = layer.id"><span class="mask-list-name">{{ i + 1 }} · {{ overlayName(layer) }}</span><small>{{ layer.enabled ? '' : '已停用' }}</small></button></div>
  <template v-if="overlays.selected"><div class="mask-actions"><label><input type="checkbox" aria-label="启用图层" data-testid="overlay-enabled" :checked="overlays.selected.enabled" @change="overlays.change(l => { l.enabled = !l.enabled })" />启用图层</label><button aria-label="删除图层" data-testid="overlay-remove" @click="overlays.remove">删除</button><button aria-label="上移图层" data-testid="overlay-up" :disabled="overlays.index <= 0" @click="overlays.reorder(-1)">上移</button><button aria-label="下移图层" data-testid="overlay-down" :disabled="overlays.index === overlays.layers.length - 1" @click="overlays.reorder(1)">下移</button></div>
  <label v-if="overlays.selected.kind === 'TEXT'" class="overlay-text-label">文字内容<textarea aria-label="文字内容" data-testid="overlay-text" rows="3" :value="overlays.selected.text" @input="text" /><small>最多80个字符、3行 · 系统无衬线字体</small></label>
  <label v-for="field in fields" :key="field.key" class="mask-field">{{ field.label }}<input type="number" :aria-label="field.label" :data-testid="'overlay-' + field.key" :min="field.min" :max="field.max" :step="field.step" :value="Number(overlays.selected[field.key].toFixed(field.key === 'rotation' ? 2 : 4))" @input="number(field.key, $event)" /></label>
  <label class="mask-field">图层颜色<input type="color" aria-label="图层颜色" data-testid="overlay-color" :value="overlays.selected.color" @input="color" /></label></template></fieldset><DraftActions />
</section></template>
