<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useEditor } from "../stores/editor";
import { useMasks, layerName } from "../stores/masks";
import { keepBackground } from "../domain/mask-validation";
import DraftActions from "./DraftActions.vue";
import ImageBackgroundPicker from "./ImageBackgroundPicker.vue";
const props = withDefaults(defineProps<{ history?: boolean }>(), { history: true });
const emit = defineEmits<{ "edit-mask": [] }>();
const editor = useEditor(), masks = useMasks();
const current = computed(() => editor.active?.draft.background ?? keepBackground());
const source = ref(""), color = ref("#FFFFFF");
watch(() => [current.value, masks.layers, masks.selectedId], () => {
  if (current.value.mode !== "KEEP") source.value = current.value.foregroundMaskId;
  else if (!masks.layers.some(l => l.id === source.value)) source.value = masks.selectedId || masks.layers[0]?.id || "";
  if (current.value.mode === "SOLID") color.value = current.value.color;
}, { immediate: true, deep: true });
function apply(mode = current.value.mode) {
  if (mode === "KEEP") masks.background(keepBackground());
  else if (mode === "SOLID") masks.background({ mode, foregroundMaskId: source.value, backgroundBlobId: null, color: color.value });
  else if (mode === "IMAGE") { if (current.value.mode === "IMAGE") masks.background({ ...current.value, foregroundMaskId: source.value }); }
  else masks.background({ mode, foregroundMaskId: source.value, backgroundBlobId: null });
}
function editSource() { masks.select(source.value); emit("edit-mask"); }
function createSource() { masks.add("BRUSH"); emit("edit-mask"); }
function aiSubject() {
  const id = masks.addSubject();
  if (!id) return;
  source.value = id;
  if (current.value.mode === "KEEP") apply("TRANSPARENT");
}
function changeColor(event: Event) { color.value = (event.target as HTMLInputElement).value; apply(); }
</script>
<template>
  <section class="background-controls" aria-label="手动背景">
    <h3>背景替换</h3>
    <p class="mask-hint">用蒙版保留主体，可选择透明、纯色或本地图片背景。</p>
    <fieldset class="mask-settings" :disabled="!editor.canEdit">
      <label class="field">背景模式<select aria-label="背景模式" :value="current.mode" @change="apply(($event.target as HTMLSelectElement).value as 'KEEP' | 'TRANSPARENT' | 'SOLID' | 'IMAGE')">
        <option value="KEEP">保留原背景</option>
        <option v-if="current.mode === 'IMAGE'" value="IMAGE">图片背景</option>
        <option value="TRANSPARENT" :disabled="!masks.layers.length">透明背景 · 手动</option>
        <option value="SOLID" :disabled="!masks.layers.length">纯色背景 · 手动</option>
      </select></label>
      <label class="field">保留区域来源<select aria-label="背景保留区域" v-model="source" :disabled="!masks.layers.length" @change="apply()">
        <option v-if="!masks.layers.length" value="">请先添加手动蒙版</option>
        <option v-for="(layer, index) in masks.layers" :key="layer.id" :value="layer.id">{{ layerName(layer) }} {{ index + 1 }}{{ layer.mask.inverted ? ' · 反选' : '' }}{{ !layer.enabled ? ' · 处理停用' : '' }}</option>
      </select></label>
      <div v-if="current.mode === 'SOLID'" class="background-color-row">
        <label>背景颜色<input aria-label="背景颜色" type="color" :value="color" @input="changeColor" /></label>
        <input aria-label="背景颜色十六进制" type="text" maxlength="7" :value="color" @change="changeColor" />
      </div>
      <button v-if="source" aria-label="编辑背景保留区域" @click="editSource">编辑保留区域</button>
      <button aria-label="AI 识别主体" :disabled="!editor.canEdit" @click="aiSubject">AI 识别主体（人像 + 发丝）</button>
      <button v-if="!masks.layers.length" aria-label="添加背景画笔选区" @click="createSource">添加画笔保留区域</button>
      <button aria-label="恢复原背景" :disabled="current.mode === 'KEEP'" @click="apply('KEEP')">恢复原背景</button>
    </fieldset>
    <p v-if="current.mode === 'TRANSPARENT'" class="mask-hint">透明区域使用画布检查底色显示，检查底色不写入导出。PNG 保留透明；JPEG 会将透明区域合成白底。</p>
    <p v-if="current.mode !== 'KEEP'" class="mask-hint">保留区域跟随蒙版与反选；停用局部处理不影响选区。</p>
    <p v-if="!masks.layers.length" class="mask-hint">先添加画笔保留区域，在照片上涂出主体，再选择背景。</p>
    <ImageBackgroundPicker :foreground-mask-id="source" />
    <DraftActions v-if="props.history" />
    <p v-if="props.history && masks.message" role="status" class="mask-hint">{{ masks.message }}</p>
    <details class="unavailable-details"><summary>AI 主体识别说明</summary><p>「AI 识别主体」使用本机 CPU 语义分割模型（MediaPipe Selfie Multiclass），逐像素区分背景、头发、皮肤、衣物并生成软边蒙版，不联网、不上传照片。背景可使用透明、纯色或导入的图片，生成式背景尚未提供；主体占画面比例过小或没有人物时会明确提示识别失败。</p></details>
  </section>
</template>
