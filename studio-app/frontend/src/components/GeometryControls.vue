<script setup lang="ts">
import { useEditor } from "../stores/editor";
import Icon from "./Icon.vue";
const editor = useEditor();
function value(key: "x" | "y" | "width" | "height", event: Event) {
  const doc = editor.active;
  if (!doc) return;
  const v = Number((event.target as HTMLInputElement).value);
  if (Number.isFinite(v))
    editor.crop({ ...doc.draft.framing?.crop, [key]: v / 100 });
}
</script>
<template>
  <fieldset class="geometry-controls" :disabled="!editor.canEdit">
    <div class="geometry-buttons">
      <button
        :class="{ active: editor.active?.cropEditing }"
        :disabled="!editor.active?.originalUrl"
        @click="
          editor.active &&
          (editor.active.cropEditing = !editor.active.cropEditing)
        "
      >
        <Icon name="Crop" />{{
          editor.active?.cropEditing ? "完成裁剪" : "裁剪"
        }}</button
      ><button aria-label="顺时针旋转90度" @click="editor.rotate">
        <Icon name="RotateCw" />90°</button
      ><button
        aria-label="水平翻转"
        :aria-pressed="editor.active?.draft.framing?.flipX"
        @click="editor.flip('flipX')"
      >
        <Icon name="FlipHorizontal2" /></button
      ><button
        aria-label="垂直翻转"
        :aria-pressed="editor.active?.draft.framing?.flipY"
        @click="editor.flip('flipY')"
      >
        <Icon name="FlipVertical2" />
      </button>
    </div>
    <div v-if="editor.active?.cropEditing" class="crop-fields">
      <label
        v-for="field in [
          { key: 'x' as const, label: '左侧 %' },
          { key: 'y' as const, label: '顶部 %' },
          { key: 'width' as const, label: '宽度 %' },
          { key: 'height' as const, label: '高度 %' },
        ]"
        :key="field.key"
        >{{ field.label
        }}<input
          type="number"
          min="0"
          max="100"
          step="0.1"
          :value="
            Math.round(editor.active.draft.framing?.crop[field.key] * 1000) / 10
          "
          @change="value(field.key, $event)" /></label
      ><button @click="editor.crop({ x: 0, y: 0, width: 1, height: 1 })">
        重置裁剪
      </button>
      <p class="muted">在原图上拖拽框选。先裁剪，再旋转和翻转。</p>
    </div>
  </fieldset>
</template>
