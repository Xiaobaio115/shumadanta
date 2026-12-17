<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { CullingItem } from "../api/culling";
import { api, artifactUrl } from "../api/client";
import { useDetailPreview } from "../composables/useDetailPreview";
import { useDisplayDensity } from "../composables/useDisplayDensity";
import { originalEyeRegion } from "../domain/eye-region";
import type { CullingFaceState } from "../composables/useCullingFaces";
import { eyeReviewText } from "../domain/culling-faces";
const props = defineProps<{
  item: CullingItem;
  state?: CullingFaceState;
  busy: boolean;
  easy: boolean;
}>();
const emit = defineEmits<{ inspect: []; stop: [] }>();
const faceIndex = ref(0),
  broken = ref(false);
const face = computed(() => props.state?.faces[faceIndex.value]);
watch(
  [() => props.item.photoId, () => props.item.previewArtifactId],
  () => {
    faceIndex.value = 0;
    broken.value = false;
  },
);
watch(
  () => props.state?.faces.length ?? 0,
  (length) => { if (faceIndex.value >= length) faceIndex.value = 0; },
);
const side = ref<number | null>(null), zoom = ref(1), density = useDisplayDensity();
const viewer = ref<HTMLElement>();
const eye = computed(() => side.value === null ? undefined : face.value?.eyes[side.value]);
watch([face, () => props.easy, () => props.item.photoId, () => props.state?.status], () => {
  side.value = null;
  zoom.value = 1;
});
// Periodic run refreshes replace item objects even when their source has not changed.
// Watch stable identities so a slow full-resolution render survives that refresh.
const selectedPhoto = computed(() => props.item.photoId);
const { url, status, error, failedImage, retry } = useDetailPreview(() => {
  const photoId = selectedPhoto.value, center = eye.value?.center;
  if (props.easy || !center || props.state?.status !== "ready") return null;
  return { delay: 120, async prepare(signal) {
    const analysis = props.item.analysis;
    if (!analysis) throw new Error("请重新检查人脸。");
    return originalEyeRegion(await api.photo(photoId, signal), photoId, analysis, center);
  } };
});
const size = computed(() => ({
  width: Math.min(256, props.item.analysis?.width ?? 0) * zoom.value / density.value + "px",
  height: Math.min(256, props.item.analysis?.height ?? 0) * zoom.value / density.value + "px",
}));
function focusEye() {
  const box = viewer.value, analysis = props.item.analysis, center = eye.value?.center;
  if (!box || !analysis || !center) return;
  const offset = (t: number, length: number, span: number) => {
    const start = Math.max(0, Math.min(length - 256, Math.floor(t * length) - 128));
    return (t * length - start) * zoom.value / density.value - span / 2;
  };
  box.scrollLeft = offset(center.x, analysis.width, box.clientWidth);
  box.scrollTop = offset(center.y, analysis.height, box.clientHeight);
}
watch([zoom, density, eye, url], focusEye, { flush: "post" });
const number = (value: number | null) =>
  value === null ? "未提供" : value.toFixed(3);
</script>
<template>
  <section
    class="culling-face-review"
    :data-photo-id="item.photoId"
    aria-label="人脸与眼部检查"
  >
    <div class="face-review-heading">
      <strong>{{ easy ? "看看眼睛状态" : "人脸与眼部复核" }}</strong>
      <button
        v-if="state?.status !== 'loading'"
        type="button"
        :disabled="busy || !item.analysis"
        @click="emit('inspect')"
      >
        {{ state?.status === "ready" ? "重新检查" : state ? "重试人脸检查" : "检查人脸" }}
      </button>
      <button
        v-if="state?.status === 'loading'"
        type="button"
        @click="emit('stop')"
      >
        停止等待
      </button>
      <select
        v-if="state && state.faces.length > 1"
        v-model="faceIndex"
        aria-label="查看哪张人脸"
      >
        <option
          v-for="(candidate, i) in state.faces"
          :key="candidate.id"
          :value="i"
        >
          人脸 {{ i + 1 }}
        </option>
      </select>
    </div>
    <p v-if="!state" class="face-review-note">
      在本机检查眼部开合，保留或跳过由你决定。
    </p>
    <p v-else :role="state.status === 'error' ? 'alert' : 'status'">
      {{ state.message
      }}<span v-if="state.status === 'loading'">
        {{ Math.round(state.progress * 100) }}%</span
      >
    </p>
    <div v-if="face && state?.status === 'ready'" class="face-review-result">
      <div v-if="eye && !easy" ref="viewer" class="eye-viewer" tabindex="0" :aria-label="'画面' + eye.side + '眼原图局部'">
        <img v-if="url" :key="url" data-testid="eye-pixels" :src="url" :style="size"
          :alt="'画面' + eye.side + '眼原图局部 ' + zoom * 100 + '%'" @load="focusEye" @error="failedImage" />
        <span v-else-if="error" role="alert">{{ error }} <button type="button" @click="retry++">重试</button></span>
        <span v-else role="status">{{ status }}</span>
      </div>
      <svg
        v-else-if="item.previewArtifactId && !broken"
        :viewBox="face.crop.join(' ')"
        class="face-review-crop"
        role="img"
        :aria-label="'人脸 ' + (faceIndex + 1) + ' 原始代理放大'"
      >
        <image
          :href="artifactUrl(item.previewArtifactId)"
          :width="item.analysis!.width"
          :height="item.analysis!.height"
          preserveAspectRatio="none"
          @error="broken = true"
        />
      </svg>
      <p v-else class="face-review-note">人脸代理无法读取，请在原图中复核。</p>
      <div class="face-review-details">
        <div v-if="!easy && item.analysis" class="eye-tools" role="group" aria-label="原图眼部核对">
          <button v-for="(candidate, i) in face.eyes" :key="candidate.side" type="button"
            :data-testid="i === 0 ? 'eye-left' : 'eye-right'" :aria-pressed="side === i"
            @click="side = side === i ? null : i">画面{{ candidate.side }}眼</button>
          <button v-if="eye" type="button" data-testid="eye-zoom" :aria-label="'切换至 ' + (zoom === 1 ? '200%' : '100%')"
            @click="zoom = zoom === 1 ? 2 : 1">{{ zoom * 100 }}%</button>
        </div>
        <p v-if="eye && !easy" class="face-review-note">原图局部 · 不含编辑效果。再点同侧返回人脸。</p>
        <div data-testid="face-expression-review">
          <p v-for="(eye, index) in face.expression.eyes" :key="eye.side" class="needs-review">
            画面{{ eye.side }}眼 · {{ eyeReviewText(face.eyes[index]!, eye.hint) }}
          </p>
          <p>{{ face.expression.mouth }}</p>
          <p v-if="!face.expression.available" class="face-review-note">这是旧版定位结果，可重新检查获取模型信号。</p>
        </div>
        <p class="face-review-note">{{ face.caution }}</p>
        <details v-if="!easy" data-testid="face-review-measurements">
          <summary>查看测量参考</summary>
          <p>
            眼部开合比 · 左 {{ number(face.eyes[0]!.ratio) }} / 右
            {{ number(face.eyes[1]!.ratio) }}；唇间开合比
            {{ number(face.mouthRatio) }}。
          </p>
          <p v-if="face.expression.scores">模型闭眼系数 · 画面左 {{ number(face.expression.eyes[0]!.blink) }} / 右 {{ number(face.expression.eyes[1]!.blink) }}；嘴角上扬 · 模型左 {{ number(face.expression.scores.scores.mouthSmileLeft) }} / 右 {{ number(face.expression.scores.scores.mouthSmileRight) }}；张口 {{ number(face.expression.scores.scores.jawOpen) }}。</p>
          <p>系数不是概率。阈值仅供复核，未做人群标定；不判断情绪、微笑质量或审美，也不会自动淘汰。</p>
        </details>
      </div>
    </div>
    <p
      v-if="state && (state.skipped || state.truncated)"
      class="face-review-note"
    >
      {{ state.skipped ? state.skipped + " 张候选人脸未完成精细定位。" : ""
      }}{{ state.truncated ? "人脸数量达到检测上限，结果不完整。" : "" }}
    </p>
  </section>
</template>
<style scoped>
.culling-face-review {
  padding: 10px 16px;
  border-top: 1px solid var(--border);
  font-size: 11px;
  max-height: 250px;
  overflow: auto;
  flex: none;
}
.face-review-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.face-review-heading strong {
  flex: 1;
}
p {
  margin: 6px 0;
  line-height: 1.5;
}
.face-review-note {
  color: var(--muted);
}
.face-review-result {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  margin-top: 8px;
}
.face-review-crop {
  width: 128px;
  height: 128px;
  flex: none;
  background: var(--canvas, #202222);
}
.face-review-details {
  min-width: 0;
}
.eye-tools {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.eye-tools button { font-size: 11px; min-height: 26px; padding: 3px 7px; }
.eye-tools [aria-pressed="true"] { color: var(--accent); border-color: var(--accent); }
.eye-viewer {
  display: grid;
  grid-template-columns: max-content;
  place-content: safe center;
  flex: 0 0 min(46%, 272px);
  min-width: 0;
  height: 164px;
  overflow: auto;
  background: var(--canvas, #202222);
}
.eye-viewer img { display: block; max-width: none; max-height: none; image-rendering: pixelated; }
.eye-viewer span { width: 120px; padding: 6px; text-align: center; }
.needs-review {
  color: var(--accent);
}
summary {
  cursor: pointer;
  color: var(--muted);
}
@media (max-width: 650px) {
  .face-review-crop {
    width: 80px;
    height: 96px;
  }
  .culling-face-review {
    max-height: 180px;
    padding: 8px 10px;
  }
}
</style>
