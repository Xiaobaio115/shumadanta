<script setup lang="ts">
import { computed } from "vue";
import DraftActions from "./DraftActions.vue";
import { useEditor } from "../stores/editor";
import { colorFields, zeroColor } from "../domain/recipe";
const props = defineProps<{ simple?: boolean }>();
const editor = useEditor();
const params = computed(
  () => editor.active?.draft.colorNodes?.[0]?.params ?? zeroColor(),
);
const fields = computed(() =>
  props.simple
    ? colorFields.filter((f) =>
        ["exposureEv", "contrast", "saturation", "temperatureOffset"].includes(
          f.key,
        ),
      )
    : colorFields,
);
</script>
<template>
  <fieldset class="color-controls" :disabled="!editor.canEdit">
    <div v-for="field in fields" :key="field.key" class="parameter">
      <div class="parameter-label">
        <label :for="`color-${field.key}`">{{ field.label }}</label
        ><input
          :id="`number-${field.key}`"
          :value="params[field.key]"
          type="number"
          :min="field.min"
          :max="field.max"
          :step="field.step"
          :aria-label="`${field.label}数值`"
          @change="
            editor.color(
              field.key,
              Number(($event.target as HTMLInputElement).value),
            )
          "
        />
      </div>
      <input
        :id="`color-${field.key}`"
        type="range"
        :min="field.min"
        :max="field.max"
        :step="field.step"
        :value="params[field.key]"
        @input="
          editor.color(
            field.key,
            Number(($event.target as HTMLInputElement).value),
          )
        "
      />
      <div class="parameter-ticks">
        <span>{{ field.min }}</span
        ><button
          :aria-label="`重置${field.label}`"
          @click="editor.color(field.key, 0)"
        >
          重置</button
        ><span>+{{ field.max }}</span>
      </div>
    </div>
    <p v-if="simple && editor.active?.draft.advancedColor" class="mask-hint">已保留专业调色；切换到专业工作室可调整曲线、HSL、LUT和颗粒。</p>
    <DraftActions />
  </fieldset>
</template>
