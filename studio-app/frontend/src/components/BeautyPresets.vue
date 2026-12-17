<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { BEAUTY_PRESETS, beautyPreset, type BeautyLevel } from "../domain/beauty";
import { useEditor } from "../stores/editor";
import { useFaceDetection } from "../stores/face-detection";
const props = defineProps<{ easy?: boolean }>();
const editor = useEditor(), faces = useFaceDetection();
const busyText = computed(() => faces.beautySampling ? "正在检查面颊取色…" : faces.job
  ? "正在定位人脸 " + Math.round((faces.job.progress ?? 0) * 100) + "%"
  : "正在准备本机人脸定位…");
const disabled = computed(() => !editor.canEdit || faces.beautifying || faces.beautyRetrying || faces.finePreparing || faces.busy || !faces.fineAvailable || !faces.protectionAvailable || !faces.sharedProtectionAvailable);
const reason = computed(() => !faces.fineAvailable ? "精细人脸定位不可用" : !faces.protectionAvailable ? "五官保护服务暂不可用" : "多人五官保护服务暂不可用");
const panel = ref<HTMLElement | null>(null), failure = ref<HTMLElement | null>(null);
const showError = computed(() => !!faces.error && faces.errorSource === "beauty" && !faces.beautifying && !faces.beautyRetrying);
async function revealFeedback(origin: Element | null) {
  await nextTick();
  // Do not steal focus after the user has moved to another tool or photo.
  if (!panel.value?.isConnected || (document.activeElement !== origin && document.activeElement !== document.body)) return;
  const target = showError.value ? failure.value : faces.beautyRetryMessage
    ? panel.value.querySelector<HTMLElement>('[data-testid="beauty-natural"]') : null;
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" });
}
async function run(level: BeautyLevel) {
  const origin = document.activeElement;
  await faces.beautify(level);
  await revealFeedback(origin);
}
async function retry() {
  const origin = document.activeElement;
  await faces.retryBeautyDetection();
  await revealFeedback(origin);
}
</script>
<template>
  <section ref="panel" class="beauty-presets" :class="{ easy: props.easy }" aria-label="一键自然美颜" data-testid="beauty-presets">
    <header class="beauty-head">
      <div>
        <h3>一键自然美颜</h3>
        <p>皮肤柔化，保留五官细节；不是换脸，也不生成新的五官。</p>
      </div>
      <span class="beauty-badge">本机 · 非生成</span>
    </header>
    <div class="beauty-levels" role="group" aria-label="美颜档位">
      <button
        v-for="preset in BEAUTY_PRESETS"
        :key="preset.id"
        type="button"
        :data-testid="'beauty-' + preset.id.toLowerCase()"
        :class="{ active: faces.beautyState.level === preset.id }"
        :aria-pressed="faces.beautyState.level === preset.id"
        :aria-label="'一键美颜 ' + preset.label"
        :disabled="disabled"
        @click="run(preset.id)"
      >
        <strong>{{ preset.label }}</strong>
        <small>{{ preset.hint }}</small>
      </button>
    </div>
    <p v-if="faces.beautifying || faces.beautyRetrying" role="status" class="beauty-status" data-testid="beauty-status">{{ busyText }}</p>
    <p v-else-if="faces.beautyRetryMessage && !faces.error" role="status" class="beauty-status" data-testid="beauty-retry-status">{{ faces.beautyRetryMessage }}</p>
    <p v-else-if="faces.beautyState.tracked" role="status" class="beauty-status" data-testid="beauty-status">
      <template v-if="!faces.beautyState.count">本次美颜已无柔肤选区，可重新选择档位创建，也可通过草稿撤销或重做恢复之前的状态。</template>
      <template v-else>
        <template v-if="faces.beautyState.count < faces.beautyState.total">本次剩余 {{ faces.beautyState.count }} 个柔肤选区（原有 {{ faces.beautyState.total }} 个），切换档位仅更新剩余柔肤层。</template>
        <template v-if="faces.beautyState.level">当前 {{ faces.beautyState.count }} 个柔肤选区使用「{{ beautyPreset(faces.beautyState.level).label }}」档。</template>
        <template v-else>当前 {{ faces.beautyState.count }} 个柔肤选区已调整，未统一使用预设档位。</template>
        可撤销或重做，也可在下方继续微调。
        <span v-if="faces.beautyState.count > 1">多人相互遮挡时，请放大检查相邻人脸的选区边缘。</span>
        <span v-if="faces.beautySamplingMessage" data-testid="beauty-sampling-status">{{ faces.beautySamplingMessage }}</span>
      </template>
    </p>
    <p v-else-if="props.easy && faces.message && !faces.error" role="status" class="beauty-status" data-testid="beauty-status">{{ faces.message }}</p>
    <p v-if="!faces.fineAvailable" role="status" class="beauty-status">
      {{ reason }}。<button type="button" class="beauty-link" :disabled="faces.capabilityBusy" @click="faces.refreshCapability">{{ faces.capabilityBusy ? "正在检查" : "重新检查" }}</button>
    </p>
    <p v-else-if="!faces.protectionAvailable || !faces.sharedProtectionAvailable" role="status" class="beauty-status">
      {{ reason }}。<button type="button" class="beauty-link" :disabled="faces.capabilityBusy" @click="faces.refreshCapability">{{ faces.capabilityBusy ? "正在检查" : "重新检查" }}</button>
    </p>
    <div v-if="showError" ref="failure" role="alert" tabindex="-1" class="beauty-status error" data-testid="beauty-error">
      <p>{{ faces.error }}</p>
      <button v-if="faces.running" type="button" class="beauty-link" :disabled="faces.loading || faces.cancelling" @click="faces.resumePolling">重试查询</button>
      <button v-else type="button" class="beauty-link" data-testid="beauty-retry" :disabled="!editor.canEdit || !faces.fineAvailable || faces.busy || faces.finePreparing" @click="retry">重新检测人脸</button>
    </div>
  </section>
</template>
<style scoped>
.beauty-presets { display: grid; gap: 10px; padding-bottom: 14px; border-bottom: 1px solid var(--border); }
.beauty-presets.easy { padding: 4px 0 16px; }
.beauty-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.beauty-head h3 { margin: 0 0 3px; }
.beauty-head p { margin: 0; color: var(--muted); font-size: 11px; line-height: 1.5; }
.beauty-badge { flex: none; border: 1px solid var(--border); border-radius: 999px; padding: 2px 7px; color: var(--muted); font-size: 10px; white-space: nowrap; }
.beauty-levels { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.beauty-levels button { display: grid; gap: 4px; justify-items: start; padding: 9px 8px; border-radius: 8px; text-align: left; white-space: normal; line-height: 1.35; }
.beauty-presets.easy .beauty-levels button { padding: 12px 10px; border-radius: 10px; }
.beauty-levels button strong { font-size: 12px; }
.beauty-levels button small { color: var(--muted); font-size: 10px; }
.beauty-levels button.active { border-color: var(--accent); background: var(--accent-soft); }
.beauty-levels button.active small { color: var(--accent); }
.beauty-status { margin: 0; color: var(--muted); font-size: 11px; line-height: 1.55; }
.beauty-status.error { color: var(--error); }
.beauty-link { display: inline; min-height: 0; padding: 0; border: 0; background: none; color: var(--accent); font-size: 11px; text-decoration: underline; }
.beauty-link:hover:not(:disabled) { background: none; }
.beauty-status.error p { margin: 0 0 6px; }
.beauty-status.error:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 4px; }
</style>
