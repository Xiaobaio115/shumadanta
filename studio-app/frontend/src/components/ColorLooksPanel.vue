<script setup lang="ts">
import { useId } from "vue";
import { colorPresets } from "../domain/color-tools";
import { useColorLooks } from "../composables/useColorLooks";
import Icon from "./Icon.vue";
const emit = defineEmits<{ close: [] }>();
const id = useId();
const {
  candidate,
  isLivePreset,
  undoPreset,
  strength,
  analyzing,
  error,
  status,
  blockedReason,
  analysisDisabledReason,
  applyDisabledReason,
  differences,
  selectPreset,
  analyze,
  apply,
  clear,
} = useColorLooks();
function close() {
  clear();
  emit("close");
}
function display(value: number | undefined, signed = false) {
  if (value === undefined || !Number.isFinite(value)) return "—";
  if (Object.is(value, -0) || Math.abs(value) < 0.005) return "0.00";
  return `${signed && value > 0 ? "+" : ""}${value.toFixed(2)}`;
}
</script>
<template>
  <section class="color-looks-panel" aria-label="滤镜与调色建议">
    <div class="looks-analysis">
      <div class="looks-section-heading">
        <strong>基础调色建议</strong
        ><span class="looks-method">亮度规则 · 本机分析</span>
      </div>
      <p class="looks-help">
        分析原始预览的亮度，生成待确认的曝光、高光与阴影建议。
      </p>
      <div class="looks-analysis-actions">
        <button
          :disabled="!!analysisDisabledReason"
          :title="analysisDisabledReason || undefined"
          :aria-describedby="`${id}-analysis-note`"
          @click="analyze"
        >
          <Icon
            :name="analyzing ? 'LoaderCircle' : 'SlidersHorizontal'"
            :class="{ spin: analyzing }"
            :size="15"
          />
          {{ analyzing ? "正在分析…" : "分析原图" }}
        </button>
        <button v-if="analyzing" @click="clear('已取消分析，草稿未改变。')">
          取消分析
        </button>
      </div>
      <p :id="`${id}-analysis-note`" class="looks-help">
        {{
          analysisDisabledReason || "分析仅生成候选，点击「应用到草稿」后生效。"
        }}
      </p>
    </div>
    <fieldset class="looks-presets" :disabled="!!blockedReason || analyzing">
      <legend>滤镜预设 <span>5 款参数风格 · 即时预览</span></legend>
      <p class="looks-help">
        选择预设、调整强度会立即更新草稿与预览；保存版本仍需手动确认。
      </p>
      <div class="looks-preset-list">
        <button
          v-for="preset in colorPresets"
          :key="preset.id"
          class="looks-preset"
          :aria-pressed="candidate?.id === preset.id"
          :aria-label="preset.name"
          @click="selectPreset(preset.id)"
        >
          <span class="looks-preset-name"
            >{{ preset.name
            }}<Icon v-if="candidate?.id === preset.id" name="Check" :size="14"
          /></span>
          <span class="looks-preset-description">{{ preset.description }}</span>
        </button>
      </div>
    </fieldset>
    <p v-if="blockedReason" class="looks-help" role="status">
      {{ blockedReason }}
    </p>
    <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
    <div v-if="candidate" class="looks-candidate">
      <div class="looks-section-heading">
        <strong>{{ candidate.name }}</strong
        ><span class="looks-method">{{
          isLivePreset ? "实时草稿" : "待应用"
        }}</span>
      </div>
      <p class="looks-help">{{ candidate.description }}</p>
      <template v-if="candidate.suggestion">
        <ul class="looks-reasons">
          <li v-for="reason in candidate.suggestion.reasons" :key="reason">
            {{ reason }}
          </li>
        </ul>
        <p
          v-for="warning in candidate.suggestion.warnings"
          :key="warning"
          class="looks-warning"
        >
          {{ warning }}
        </p>
      </template>
      <div class="looks-strength">
        <div class="parameter-label">
          <label :for="`${id}-strength`">强度</label>
          <label class="looks-strength-number"
            ><input
              v-model.number="strength"
              type="number"
              min="0"
              max="100"
              step="1"
              aria-label="滤镜强度数值"
            />%</label
          >
        </div>
        <input
          :id="`${id}-strength`"
          v-model.number="strength"
          type="range"
          min="0"
          max="100"
          step="1"
          aria-label="滤镜强度"
        />
      </div>
      <p
        v-if="candidate.snapshot.recipe.colorNodes[0]?.enabled === false"
        class="looks-warning"
      >
        {{
          isLivePreset
            ? "选择前的调色已停用；非零强度会启用调色，0 强度或撤销恢复原停用状态。"
            : "原调色已停用；应用非零强度时将启用调色。"
        }}
      </p>
      <table class="looks-differences">
        <caption>
          七项参数差异
        </caption>
        <thead>
          <tr>
            <th scope="col">调整项</th>
            <th scope="col">{{ isLivePreset ? "选择前" : "当前" }}</th>
            <th scope="col">{{ isLivePreset ? "滤镜参数" : "候选" }}</th>
            <th scope="col">变化</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="field in differences"
            :key="field.key"
            :class="{
              changed:
                field.after !== undefined && field.before !== field.after,
            }"
          >
            <th scope="row">{{ field.label }}</th>
            <td>{{ display(field.before) }}</td>
            <td>{{ display(field.after) }}</td>
            <td>{{ display(field.delta, true) }}</td>
          </tr>
        </tbody>
      </table>
      <p class="looks-help" :id="`${id}-apply-note`">
        {{
          isLivePreset
            ? "始终以选择前的调色为基线，切换预设与强度不累加。裁剪及其他编辑保留；收起保留草稿，历史需点击「保存版本」。"
            : "替换七项调色，保留裁剪、旋转与其他编辑。应用后仍是草稿，历史需点击「保存版本」。"
        }}
      </p>
      <p v-if="strength === 0" class="looks-warning">
        {{
          isLivePreset
            ? "强度为 0，已完整还原选择前的调色，其他编辑保留。"
            : "强度为 0，不修改草稿，也不启用已停用的调色。"
        }}
      </p>
      <p v-if="applyDisabledReason" class="looks-help">
        {{ applyDisabledReason }}
      </p>
      <div v-if="isLivePreset" class="looks-apply-actions">
        <button :disabled="!!blockedReason" @click="undoPreset">
          撤销本次滤镜
        </button>
        <button class="primary" @click="close">完成滤镜</button>
      </div>
      <div v-else class="looks-apply-actions">
        <button @click="clear('候选已取消，草稿未改变。')">取消候选</button>
        <button
          class="primary"
          :disabled="!!applyDisabledReason"
          :aria-describedby="`${id}-apply-note`"
          @click="apply"
        >
          应用到草稿
        </button>
      </div>
    </div>
    <p v-if="status" class="looks-feedback" role="status">{{ status }}</p>
    <p class="looks-help looks-limits">
      亮度规则不识别人脸或场景。夜景、剪影、逆光和艺术曝光可能不适合建议参数，请以实际预览判断。
    </p>
    <button class="looks-close" @click="close">收起调色建议与滤镜</button>
  </section>
</template>
