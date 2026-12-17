<script setup lang="ts">
import { computed, onBeforeUnmount } from "vue";
import { useFaceDetection } from "../stores/face-detection";
import { useEditor } from "../stores/editor";
import { useMasks } from "../stores/masks";
const faces = useFaceDetection(), editor = useEditor(), masks = useMasks();
const progress = computed(() => Math.round((faces.job?.progress ?? 0) * 100));
const status = computed(() => faces.cancelling ? "正在取消检测" : faces.loading ? "正在查询人脸检测任务" : faces.job?.state === "QUEUED" ? "人脸检测排队中" : faces.job?.state === "RETRY_WAIT" ? "等待重试检测" : faces.job?.state === "CANCEL_REQUESTED" ? "已请求取消检测" : "正在检测人脸");
onBeforeUnmount(faces.finishReview);
</script>
<template>
  <section class="face-detection-controls" aria-label="人脸检测">
    <label class="face-precision">定位方式
      <select v-model="faces.precision" aria-label="人脸定位方式" :disabled="faces.busy">
        <option value="BASIC">快速定位 · 五点参考</option>
        <option value="FINE">精细定位 · 五官轮廓</option>
      </select>
    </label>
    <div class="mask-actions">
      <button :disabled="!editor.canEdit || !faces.available || faces.busy || editor.active?.photo.importState !== 'READY'" @click="faces.start()">检测人脸</button>
      <button v-if="faces.busy" :disabled="faces.cancelling" @click="faces.cancel">取消检测</button>
      <button v-else-if="faces.detection" @click="faces.cancel">关闭检测结果</button>
    </div>
    <p v-if="faces.precision === 'BASIC'" class="mask-hint">按五点近似保护眼眉和嘴唇；请检查保护孔位置与范围。未识别皮肤边界。</p>
    <p v-else class="mask-hint">本地478点定位眼眉、嘴唇与脸廓；确认后生成可调节的椭圆保护范围。轮廓线是位置参考，未识别皮肤边界。</p>
    <p v-if="faces.detection?.skippedFaces" class="mask-hint" role="status">{{ faces.detection.skippedFaces }}个人脸未取得可靠轮廓，未为它们生成选区；可切换快速定位或手动绘制。</p>
    <p v-if="!faces.protectionAvailable && faces.available" class="mask-hint" role="status">五官保护服务暂不可用，暂不能创建选区。<button @click="faces.refreshCapability">重新检查保护能力</button></p>
    <template v-if="!faces.available">
      <p class="mask-hint" data-testid="face-unavailable">{{ faces.unavailableReason }}</p>
      <button :disabled="faces.capabilityBusy" @click="faces.refreshCapability">{{ faces.capabilityBusy ? '正在检查' : '重新检查检测能力' }}</button>
    </template>
    <div v-if="faces.busy" role="status" class="face-progress">
      <span>{{ status }}{{ faces.job ? ' · ' + progress + '%' : '' }}</span>
      <progress v-if="faces.job" aria-label="人脸检测进度" max="1" :value="faces.job.progress" />
    </div>
    <div v-if="faces.error && faces.errorSource !== 'beauty'" role="alert" class="mask-hint">
      <p>{{ faces.error }}</p>
      <button v-if="faces.running" @click="faces.resumePolling">重试查询</button>
      <button v-else-if="faces.job?.state === 'FAILED' || faces.job?.state === 'CANCELLED'" :disabled="!faces.available || !editor.canEdit || faces.busy" @click="faces.start()">重试检测</button>
      <button v-else :disabled="faces.busy" @click="faces.restoreLatest">重新查询检测记录</button>
    </div>
    <template v-if="faces.detection && faces.faces.length">
      <p class="mask-hint">{{ faces.faces.length }}个人脸候选 · 已选{{ faces.selectedIds.length }}个 · 剩余{{ Math.max(0, 8 - masks.layers.length) }}层</p>
      <div class="face-candidate-list" aria-label="人脸候选列表">
        <label v-for="(face, index) in faces.faces" :key="face.id" :class="{ selected: faces.selectedIds.includes(face.id) }">
          <input type="checkbox" :aria-label="'选择人脸 ' + (index + 1)" :checked="faces.selectedIds.includes(face.id)" :disabled="!editor.canEdit" @change="faces.toggle(face.id)" />
          <span>人脸 {{ index + 1 }}</span><small>人脸置信度 {{ (face.confidence * 100).toFixed(1) }}%</small>
        </label>
      </div>
      <p v-if="faces.detection.truncated" class="mask-hint">候选已截取置信度最高的20张人脸，请检查是否遗漏。</p>
      <button :disabled="!editor.canEdit" :aria-pressed="faces.reviewing" @click="faces.showCandidates">查看原图候选</button>
      <p v-if="faces.reviewing && !faces.previewReady" class="mask-hint">等待完整原图预览；预览就绪后可创建选区。</p>
      <p v-if="faces.selectedIds.length && faces.selectionError" class="mask-hint" role="status">{{ faces.selectionError }}</p>
      <button class="primary" :disabled="!faces.canCreate" @click="faces.createSelections">创建柔肤选区</button>
    </template>
    <p v-if="faces.message" role="status" class="mask-hint">{{ faces.message }}</p>
  </section>
</template>
<style scoped>
.face-detection-controls { display: grid; gap: 9px; padding-bottom: 14px; border-bottom: 1px solid var(--border); }
.face-precision { display: grid; gap: 6px; color: var(--muted); font-size: 11px; }
.face-precision select { width: 100%; min-height: 32px; }
.face-progress { display: grid; gap: 6px; font-size: 11px; color: var(--muted); }
.face-progress progress { width: 100%; accent-color: var(--accent); }
.face-candidate-list { display: grid; max-height: 220px; overflow-y: auto; }
.face-candidate-list label { display: flex; align-items: center; gap: 8px; padding: 8px 4px; font-size: 12px; cursor: pointer; transition: background-color 120ms ease; }
.face-candidate-list label.selected { background: var(--accent-soft); }
.face-candidate-list small { margin-left: auto; color: var(--muted); font-variant-numeric: tabular-nums; font-size: 10px; }
@media (prefers-reduced-motion: reduce) { .face-candidate-list label { transition: none; } }
</style>
