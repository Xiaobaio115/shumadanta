<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useEditor } from "../stores/editor";
import { useMasks } from "../stores/masks";
import { keepBackground } from "../domain/mask-validation";
import Icon from "./Icon.vue";
import ImageBackgroundPicker from "./ImageBackgroundPicker.vue";
import { isBackgroundSubject } from "../domain/hair-makeup";
const editor = useEditor(), masks = useMasks();
const current = computed(() => editor.active?.draft.background ?? keepBackground());
const subject = computed(() => masks.layers.find(layer => layer.id === current.value.foregroundMaskId && isBackgroundSubject(layer)) ?? masks.layers.find(isBackgroundSubject));
const solidColor = computed(() => current.value.mode === "SOLID" ? current.value.color : "");
const color = ref("#FFFFFF");
watch(() => current.value, value => {
  if (value.mode === "SOLID") color.value = value.color;
}, { immediate: true, deep: true });
function apply(mode: "TRANSPARENT" | "SOLID") {
  const id = subject.value?.id;
  if (!id) return;
  masks.background(mode === "SOLID"
    ? { mode, foregroundMaskId: id, backgroundBlobId: null, color: color.value.toUpperCase() }
    : { mode, foregroundMaskId: id, backgroundBlobId: null });
}
function cutout() {
  if (!editor.canEdit) return;
  const old = subject.value;
  if (old) masks.removeById(old.id);
  const id = masks.addSubject();
  if (!id) return;
  apply("TRANSPARENT");
}
function white() {
  color.value = "#FFFFFF";
  apply("SOLID");
}
function pickColor(event: Event) {
  color.value = (event.target as HTMLInputElement).value;
  apply("SOLID");
}
function restore() {
  masks.background(keepBackground());
}
</script>

<template>
  <div class="easy-selection easy-background" data-testid="easy-background">
    <template v-if="!subject">
      <button class="easy-selection-start" :disabled="!editor.canEdit" @click="cutout">
        <Icon name="ScanFace" :size="22" />
        <span><strong>一键抠出人像</strong><small>自动识别人像主体，照片只在本机处理</small></span>
      </button>
      <p v-if="masks.message" role="status">{{ masks.message }}</p>
      <p class="easy-selection-note">自动识别不保证逐根发丝。光照太暗、人物太小或多人重叠时，复杂边缘可切到专业模式手工修边。</p>
    </template>
    <template v-else>
      <p class="easy-background-status"><Icon name="Check" :size="16" />人像选区已加入草稿，请在画布确认效果</p>
      <div class="easy-selection-presets" aria-label="背景结果">
        <button :class="{ active: current.mode === 'TRANSPARENT' }" @click="apply('TRANSPARENT')">透明</button>
        <button :class="{ active: current.mode === 'SOLID' && solidColor === '#FFFFFF' }" @click="white">白色</button>
        <label class="easy-background-color" :class="{ active: current.mode === 'SOLID' && solidColor !== '#FFFFFF' }">
          自定义<input aria-label="自定义背景颜色" type="color" :value="color" @input="pickColor" />
        </label>
      </div>
      <ImageBackgroundPicker :foreground-mask-id="subject.id" simple />
      <p class="easy-selection-note">PNG 保留透明；JPEG 会把透明区域合成白底。生成式背景尚未提供。</p>
      <div class="easy-selection-actions">
        <button @click="cutout">重新抠图</button>
        <button @click="restore">恢复原背景</button>
      </div>
    </template>
  </div>
</template>
