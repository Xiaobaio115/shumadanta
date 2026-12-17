<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { api, artifactUrl } from "../api/client";
import type { Photo } from "../api/types";
import type {
  CullingDecision,
  CullingGroup,
  CullingItem,
} from "../api/culling";
import { useCullingRun } from "../composables/useCullingRun";
import {
  decisionLabels,
  flagLabels,
  groupLabels,
  keptPhotoIds,
  recommendationChanges,
  recommendationReason,
  runLabels,
  runProgress,
  scopeError,
} from "../domain/culling";
import { useWorkspace } from "../stores/workspace";
import { useUi } from "../stores/ui";
import Modal from "./Modal.vue";
import Icon from "./Icon.vue";
import CullingPhoto from "./CullingPhoto.vue";
import CullingCompare from "./CullingCompare.vue";
const emit = defineEmits<{ close: []; handoff: [] }>();
const ws = useWorkspace(),
  ui = useUi(),
  projectId = ws.projectId;
const controller = useCullingRun(projectId);
const {
  run,
  recent,
  selectedId,
  busy,
  loading,
  listing,
  readError,
  listError,
  actionError,
  conflict,
  storageError,
} = controller;
const scopeIds = ref(
  ws.selection.length
    ? [...ws.selection]
    : ws.photos
        .filter((photo) => photo.importState === "READY")
        .map((photo) => photo.id),
);
const scopeSource = ref(
  ws.selection.length ? "编辑器已选照片" : "当前已加载的就绪照片",
);
const extraPhotos = ref<Record<string, Photo>>({}),
  scopeLoading = ref(false);
const selectedPhoto = ref(""),
  compareId = ref(""),
  comparePeer = ref("");
const handoffBusy = ref(false),
  handoffError = ref(""),
  scopeLoadError = ref("");
const stage = ref<HTMLElement>();
let alive = true;
onBeforeUnmount(() => {
  alive = false;
});
const locked = computed(
  () => !!busy.value || handoffBusy.value || loading.value,
);
const available = computed(() => ({ ...ws.photoCache, ...extraPhotos.value }));
const candidates = computed(() => [
  ...new Set([
    ...scopeIds.value,
    ...ws.photos
      .filter((photo) => photo.importState === "READY")
      .map((photo) => photo.id),
  ]),
]);
const invalidScope = computed(() =>
  scopeError(scopeIds.value, available.value, projectId),
);
const inspected = computed(() =>
  run.value?.items.find((item) => item.photoId === selectedPhoto.value),
);
const kept = computed(() => (run.value ? keptPhotoIds(run.value) : []));
const recommendations = computed(() =>
  run.value ? recommendationChanges(run.value) : [],
);
const failedJobs = computed(
  () =>
    run.value?.items
      .filter((item) => ["FAILED", "CANCELLED"].includes(item.jobState))
      .map((item) => item.jobId) ?? [],
);
const cancellableJobs = computed(
  () =>
    run.value?.items
      .filter((item) =>
        ["QUEUED", "RUNNING", "RETRY_WAIT"].includes(item.jobState),
      )
      .map((item) => item.jobId) ?? [],
);
const sections = computed(() => {
  const value = run.value;
  if (!value) return [];
  const groups = value.groups.map((group) => ({
    id: group.id,
    title: groupLabels[group.kind],
    group: group as CullingGroup | null,
    items: group.photoIds
      .map((id) => value.items.find((item) => item.photoId === id))
      .filter((item): item is CullingItem => !!item),
  }));
  const grouped = new Set(value.groups.flatMap((group) => group.photoIds));
  const others = value.items.filter((item) => !grouped.has(item.photoId));
  if (others.length)
    groups.push({
      id: "ungrouped",
      title:
        value.state === "RUNNING"
          ? "正在分析 · 完成后分组"
          : "未完成分析 · 可手工决定",
      group: null,
      items: others,
    });
  return groups;
});
const inspectedGroup = computed(() =>
  run.value?.groups.find((group) =>
    group.photoIds.includes(selectedPhoto.value),
  ),
);
watch(
  () => run.value?.id,
  () => {
    selectedPhoto.value = run.value?.items[0]?.photoId ?? "";
    compareId.value = "";
    handoffError.value = "";
  },
);
async function resolveScope() {
  scopeLoading.value = true;
  const missing = scopeIds.value.filter((id) => !available.value[id]);
  const results = await Promise.allSettled(
    missing.map(async (id) => {
      const photo = await api.photo(id);
      if (alive) extraPhotos.value[id] = photo;
    }),
  );
  if (alive) {
    scopeLoading.value = false;
    scopeLoadError.value = results.some((value) => value.status === "rejected")
      ? "部分已选照片无法读取，可重新读取范围或移除不可用项。"
      : "";
  }
}
onMounted(() => {
  void controller.init();
  void resolveScope();
});
function toggleScope(id: string) {
  scopeIds.value = scopeIds.value.includes(id)
    ? scopeIds.value.filter((value) => value !== id)
    : [...scopeIds.value, id];
}
function setScope(selection: boolean) {
  scopeIds.value = selection
    ? [...ws.selection]
    : ws.photos
        .filter((photo) => photo.importState === "READY")
        .map((photo) => photo.id);
  scopeSource.value = selection ? "编辑器已选照片" : "当前已加载的就绪照片";
  void resolveScope();
}
function start() {
  if (!invalidScope.value && !scopeLoading.value)
    void controller.create([...scopeIds.value]);
}
function compare(item: CullingItem) {
  selectedPhoto.value = item.photoId;
  const group = run.value?.groups.find((value) =>
    value.photoIds.includes(item.photoId),
  );
  comparePeer.value =
    group?.photoIds.find(
      (id) => id !== item.photoId && id === group.recommendedPhotoId,
    ) ??
    group?.photoIds.find((id) => id !== item.photoId) ??
    "";
  compareId.value = item.photoId;
}
function decide(photoId: string, decision: CullingDecision) {
  if (!locked.value) void controller.decide([{ photoId, decision }]);
}
async function handoff() {
  if (!run.value || !kept.value.length || locked.value || conflict.value)
    return;
  handoffBusy.value = true;
  handoffError.value = "";
  const version = run.value.version;
  try {
    await controller.refresh();
    if (!alive) return;
    if (readError.value)
      throw new Error("无法确认最新选片决定，请恢复连接后再交接。");
    if (run.value.version !== version)
      throw new Error(
        "选片决定已有更新，已载入最新结果。请核对保留照片后再次交接。",
      );
    if (run.value.state === "RUNNING")
      throw new Error("此分析正在重试，请等待完成后交接。");
    const ids = keptPhotoIds(run.value);
    if (!ids.length) throw new Error("尚无保留照片。");
    const photos = await Promise.all(ids.map((id) => api.photo(id)));
    if (!alive) return;
    if (
      photos.some(
        (photo) =>
          photo.projectId !== projectId || photo.importState !== "READY",
      )
    )
      throw new Error("部分保留照片当前不可用，编辑器选择尚未变更。");
    photos.forEach((photo) => ws.cache(photo));
    ws.selection = ids;
    ui.notice =
      "已将 " +
      ids.length +
      " 张保留照片选入编辑器。当前草稿保留，可继续编辑或导出。";
    emit("handoff");
  } catch (error) {
    if (alive)
      handoffError.value =
        error instanceof Error ? error.message : String(error);
  } finally {
    if (alive) handoffBusy.value = false;
  }
}
function keyboard(event: KeyboardEvent) {
  if (
    compareId.value ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    (event.target as HTMLElement).closest("input,select,textarea")
  )
    return;
  const item = inspected.value;
  if (!item || !run.value) return;
  const key = event.key.toLowerCase();
  const decision = ({ p: "KEEP", x: "SKIP", u: "UNREVIEWED" } as const)[
    key as "p" | "x" | "u"
  ];
  if (decision) {
    event.preventDefault();
    decide(item.photoId, decision);
  }
  if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
    event.preventDefault();
    const order = sections.value.flatMap((group) => group.items),
      index = order.findIndex((value) => value.photoId === item.photoId);
    selectedPhoto.value =
      order[
        (index + (event.key === "ArrowLeft" ? -1 : 1) + order.length) %
          order.length
      ]!.photoId;
    void nextTick(() => {
      const nodes =
        stage.value?.querySelectorAll<HTMLElement>(".culling-photo");
      Array.from(nodes ?? [])
        .find(
          (node) =>
            node.dataset.testid === "culling-photo-" + selectedPhoto.value,
        )
        ?.focus();
    });
  }
}
function dateLabel(date: string) {
  return new Date(date).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
</script>
<template>
  <Modal
    title="辅助选片"
    aria-label="辅助选片"
    class="culling-dialog"
    @close="emit('close')"
    @keydown="keyboard"
  >
    <div class="culling-toolbar">
      <div class="culling-context">
        <strong>{{ ws.currentProject?.name ?? "当前项目" }}</strong
        ><span>本机清晰度与曝光统计 · 原始照片</span>
      </div>
      <label class="culling-history"
        >最近分析<select
          aria-label="选片历史"
          :value="selectedId"
          :disabled="locked || listing"
          @change="
            controller.choose(($event.target as HTMLSelectElement).value)
          "
        >
          <option value="">新的分析</option>
          <option v-for="entry in recent" :key="entry.id" :value="entry.id">
            {{ dateLabel(entry.createdAt) }} · {{ entry.total }} 张 ·
            {{ runLabels[entry.state] }}
          </option>
        </select></label
      >
      <button
        v-if="selectedId"
        :disabled="locked"
        @click="controller.choose('')"
      >
        <Icon name="Plus" :size="14" />新分析
      </button>
      <button
        class="icon-button"
        aria-label="刷新选片结果与历史"
        :disabled="locked || listing"
        @click="
          controller.list();
          controller.refresh();
        "
      >
        <Icon name="RefreshCw" :size="15" />
      </button>
    </div>
    <div
      v-if="
        listError || readError || actionError || handoffError || storageError
      "
      class="culling-alerts"
    >
      <p v-if="listError" role="alert">
        {{ listError }}
        <button :disabled="listing" @click="controller.list()">
          重试读取历史
        </button>
      </p>
      <p v-if="readError" role="alert">
        {{ readError }}
        <button :disabled="locked" @click="controller.refresh()">
          重新读取结果
        </button>
      </p>
      <p v-if="actionError" role="alert">
        {{ actionError }}
        <button
          v-if="conflict"
          :disabled="locked"
          @click="controller.refresh()"
        >
          重新载入最新结果
        </button>
      </p>
      <p v-if="handoffError" role="alert">{{ handoffError }}</p>
      <p v-if="storageError" role="alert">
        浏览器无法记住恢复位置；已保存的决定仍可从选片历史重新打开。
      </p>
    </div>
    <div v-if="!selectedId" class="culling-setup">
      <div class="culling-scope-heading">
        <div>
          <h3>
            待分析范围 <span>{{ scopeIds.length }} 张 / 单次 1–20 张</span>
          </h3>
          <p>{{ scopeSource }}。勾选仅调整本次范围。</p>
        </div>
        <button
          class="primary"
          :disabled="
            !!invalidScope || scopeLoading || locked || listing || !projectId
          "
          @click="start"
        >
          <Icon name="Aperture" :size="15" />{{
            busy === "create" ? "正在提交…" : "开始分析"
          }}
        </button>
      </div>
      <div class="culling-scope-actions">
        <button :disabled="locked" @click="setScope(true)">
          使用编辑器已选</button
        ><button :disabled="locked" @click="setScope(false)">
          使用已加载照片</button
        ><button :disabled="locked" @click="scopeIds = []">清空范围</button
        ><span
          >已加载 {{ ws.photos.length }} 张<template v-if="ws.nextCursor">
            · 图库还有未加载照片</template
          ></span
        >
      </div>
      <p v-if="scopeLoading" role="status" class="culling-info">
        正在读取选中照片…
      </p>
      <p v-if="invalidScope" role="status" class="culling-info">
        {{ invalidScope }}
      </p>
      <p v-if="scopeLoadError" role="alert" class="culling-info">
        {{ scopeLoadError }} <button @click="resolveScope">重新读取范围</button>
      </p>
      <div v-if="candidates.length" class="culling-scope-grid">
        <label
          v-for="id in candidates"
          :key="id"
          class="culling-scope-photo"
          :class="{ chosen: scopeIds.includes(id) }"
        >
          <div>
            <img
              v-if="available[id]?.thumbnailArtifactId"
              :src="artifactUrl(available[id]?.thumbnailArtifactId)"
              :alt="available[id]?.displayName ?? id"
              loading="lazy"
            /><Icon v-else name="Image" :size="28" /><input
              type="checkbox"
              :aria-label="'纳入分析 ' + (available[id]?.displayName ?? id)"
              :checked="scopeIds.includes(id)"
              :disabled="locked"
              @change="toggleScope(id)"
            />
          </div>
          <span :title="available[id]?.displayName ?? id">{{
            available[id]?.displayName ?? id
          }}</span
          ><small v-if="available[id]?.importState !== 'READY'"
            >未就绪或不可用</small
          >
        </label>
      </div>
      <div v-else class="culling-empty">
        <Icon name="Image" :size="40" />
        <p>还没有可分析的照片</p>
        <span>关闭此窗口，在图库导入照片或调整筛选后再打开。</span>
      </div>
      <p class="culling-limit-note">
        只提供清晰度、曝光与重复/相似分组参考。不识别人脸表情、闭眼或审美；不会删除照片。
      </p>
    </div>
    <template v-else-if="run">
      <div class="culling-run-bar">
        <div>
          <strong>{{ runLabels[run.state] }}</strong
          ><span
            >{{ run.total }} 张 · 已完成 {{ run.completed
            }}<template v-if="run.failed"> · 失败 {{ run.failed }}</template
            ><template v-if="run.cancelled">
              · 已取消 {{ run.cancelled }}</template
            ></span
          >
        </div>
        <div class="culling-run-actions">
          <button
            v-if="cancellableJobs.length"
            :disabled="locked"
            @click="controller.jobs(cancellableJobs, false)"
          >
            取消剩余分析</button
          ><button
            v-if="failedJobs.length"
            :disabled="locked"
            @click="controller.jobs(failedJobs, true)"
          >
            重试未完成项</button
          ><button
            :disabled="
              locked ||
              conflict ||
              run.state === 'RUNNING' ||
              !recommendations.length
            "
            @click="controller.decide(recommendations)"
          >
            保留每组推荐
          </button>
        </div>
        <progress
          v-if="run.state === 'RUNNING'"
          :value="runProgress(run)"
          max="1"
          aria-label="选片总体进度"
        />
      </div>
      <div class="culling-workspace">
        <div ref="stage" class="culling-stage" aria-label="选片照片分组">
          <section
            v-for="(section, index) in sections"
            :key="section.id"
            class="culling-group"
            :aria-label="section.title"
          >
            <header>
              <h3>
                <span>{{ String(index + 1).padStart(2, "0") }}</span
                >{{ section.title }}
                <small>{{ section.items.length }} 张</small>
              </h3>
              <span v-if="section.group?.kind === 'EXACT'">原始像素一致</span>
            </header>
            <p v-if="section.group">
              {{ recommendationReason(section.group) }}
            </p>
            <div class="culling-photo-grid">
              <CullingPhoto
                v-for="item in section.items"
                :key="item.photoId"
                :item="item"
                :selected="selectedPhoto === item.photoId"
                :recommended="
                  section.group?.recommendedPhotoId === item.photoId
                "
                :disabled="locked"
                :decisions-disabled="conflict || run.state === 'RUNNING'"
                @inspect="selectedPhoto = item.photoId"
                @compare="compare(item)"
                @decide="decide(item.photoId, $event)"
                @retry="controller.jobs([item.jobId], true)"
                @cancel="controller.jobs([item.jobId], false)"
              />
            </div>
          </section>
        </div>
        <aside class="culling-inspector" aria-label="照片判断依据">
          <template v-if="inspected"
            ><div class="culling-inspector-heading">
              <h3>判断依据</h3>
              <span>{{ decisionLabels[inspected.decision] }}</span>
            </div>
            <strong class="culling-inspected-name">{{
              inspected.displayName
            }}</strong>
            <template v-if="inspected.analysis"
              ><div class="culling-score">
                <strong>{{ inspected.analysis.score.toFixed(1) }}</strong
                ><span>/ 100<br />综合参考分</span>
              </div>
              <dl class="culling-metrics">
                <div>
                  <dt>清晰度</dt>
                  <dd>{{ inspected.analysis.sharpness.toFixed(1) }} / 100</dd>
                </div>
                <div>
                  <dt>暗部占比</dt>
                  <dd>
                    {{ (inspected.analysis.darkFraction * 100).toFixed(1) }}%
                  </dd>
                </div>
                <div>
                  <dt>高光占比</dt>
                  <dd>
                    {{ (inspected.analysis.brightFraction * 100).toFixed(1) }}%
                  </dd>
                </div>
                <div>
                  <dt>平均亮度</dt>
                  <dd>{{ (inspected.analysis.meanLuma * 100).toFixed(1) }}%</dd>
                </div>
              </dl>
              <ul v-if="inspected.analysis.flags.length" class="culling-flags">
                <li v-for="flag in inspected.analysis.flags" :key="flag">
                  {{ flagLabels[flag] ?? flag }}
                </li>
              </ul>
              <p>
                分数结合清晰度与曝光统计，仅作相对参考。低纹理画面需人工判断。
              </p>
              <p v-if="inspectedGroup">
                {{ recommendationReason(inspectedGroup) }}
              </p></template
            >
            <p v-else>
              {{
                run.state === "RUNNING"
                  ? "统计完成后显示依据，所有任务结束后生成稳定分组。"
                  : "此照片未完成统计，可重试分析，或直接手工保留、跳过、待定。"
              }}
            </p>
            <button @click="compare(inspected)">
              <Icon name="Columns2" :size="14" />查看原始代理
            </button>
          </template>
          <div class="culling-inspector-foot">
            <p>推荐不覆盖手工跳过，也不自动跳过其他照片。</p>
            <p>仅分析原始照片，不含编辑调色。不识别表情、闭眼或审美。</p>
            <small>{{ run.algorithmVersion }}</small>
          </div>
        </aside>
      </div>
      <footer class="culling-footer">
        <div>
          <strong>已保留 {{ kept.length }} / {{ run.total }} 张</strong
          ><span>{{
            busy === "decide"
              ? "正在保存决定…"
              : conflict
                ? "请先处理版本冲突"
                : "决定保存于本机项目"
          }}</span
          ><small>← → 浏览 · P 保留 · X 跳过 · U 待定 · Enter 比对</small>
        </div>
        <button
          class="primary"
          :disabled="
            !kept.length || locked || conflict || run.state === 'RUNNING'
          "
          @click="handoff"
        >
          {{ handoffBusy ? "正在准备照片…" : "将保留照片选入编辑器" }}
        </button>
      </footer>
    </template>
    <div v-else class="culling-empty" role="status">
      <Icon
        :name="loading ? 'LoaderCircle' : 'CircleAlert'"
        :class="{ spin: loading }"
        :size="30"
      />
      <p>{{ loading ? "正在恢复选片结果…" : "此分析暂时无法读取" }}</p>
      <button v-if="!loading" @click="controller.refresh()">
        重新读取结果
      </button>
    </div>
    <CullingCompare
      v-if="compareId && run"
      :items="run.items"
      :photo-id="compareId"
      :peer-id="comparePeer"
      @close="compareId = ''"
    />
  </Modal>
</template>
<style scoped>
.dialog.culling-dialog {
  width: 1440px;
  max-width: calc(100vw - 32px);
  height: min(940px, calc(100dvh - 36px));
  max-height: calc(100dvh - 36px);
  overflow: hidden;
}
.culling-dialog[open] {
  display: flex;
  flex-direction: column;
}
.culling-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 16px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--border);
}
.culling-context {
  display: grid;
  gap: 4px;
  margin-right: auto;
  min-width: 160px;
}
.culling-context strong {
  font-size: 12px;
  font-weight: 500;
}
.culling-context span,
.culling-history,
.culling-scope-heading p,
.culling-scope-actions span,
.culling-info,
.culling-limit-note {
  font-size: 11px;
  color: var(--muted);
  line-height: 1.6;
}
.culling-history {
  display: flex;
  gap: 8px;
  align-items: center;
}
.culling-history select {
  width: 255px;
  font-size: 11px;
  color: var(--text);
}
.culling-toolbar > button {
  font-size: 11px;
}
.culling-alerts {
  padding: 9px 20px;
  background: var(--hover);
  border-bottom: 1px solid var(--border);
  max-height: 180px;
  overflow: auto;
}
.culling-alerts p {
  font-size: 12px;
  line-height: 1.8;
  overflow-wrap: anywhere;
}
.culling-alerts button {
  font-size: 11px;
  padding: 2px 7px;
  min-height: 27px;
  margin-left: 6px;
}
.culling-setup {
  overflow: auto;
  flex: 1;
  min-height: 0;
  padding: 22px;
}
.culling-scope-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 16px;
}
.culling-scope-heading h3 span {
  font-weight: 400;
  font-size: 12px;
  color: var(--muted);
  margin-left: 10px;
}
.culling-scope-heading p {
  margin-top: 6px;
}
.culling-scope-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}
.culling-scope-actions button {
  font-size: 11px;
}
.culling-scope-actions span {
  margin-left: auto;
}
.culling-info {
  margin: 10px 0;
  color: var(--text);
}
.culling-scope-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(155px, 1fr));
  gap: 18px 14px;
  margin: 18px 0;
}
.culling-scope-photo {
  min-width: 0;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 11px;
}
.culling-scope-photo > div {
  position: relative;
  background: var(--canvas, #202222);
  aspect-ratio: 4 / 3;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px solid transparent;
  border-radius: 3px;
}
.culling-scope-photo.chosen > div {
  border-color: var(--accent);
}
.culling-scope-photo img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.culling-scope-photo input {
  position: absolute;
  bottom: 8px;
  right: 8px;
  width: 17px;
  height: 17px;
}
.culling-scope-photo > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.culling-scope-photo small {
  color: var(--muted);
}
.culling-limit-note {
  border-top: 1px solid var(--border);
  padding-top: 14px;
}
.culling-empty {
  flex: 1;
  min-height: 220px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 24px;
  color: var(--muted);
  text-align: center;
}
.culling-empty span {
  font-size: 12px;
}
.culling-run-bar {
  position: relative;
  padding: 10px 20px 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--border);
}
.culling-run-bar > div:first-child {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
}
.culling-run-bar strong {
  font-size: 12px;
  font-weight: 500;
}
.culling-run-bar span {
  font-size: 11px;
  color: var(--muted);
}
.culling-run-actions {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}
.culling-run-actions button {
  font-size: 11px;
}
.culling-run-bar progress {
  position: absolute;
  bottom: -1px;
  left: 0;
  width: 100%;
  height: 3px;
  accent-color: var(--accent);
}
.culling-workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 248px;
}
.culling-stage {
  overflow: auto;
  min-width: 0;
  padding: 8px 22px 24px;
  background: var(--bg);
}
.culling-group {
  padding: 20px 0;
  border-bottom: 1px solid var(--border);
}
.culling-group:last-child {
  border-bottom: 0;
}
.culling-group > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.culling-group h3 {
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 10px;
}
.culling-group h3 > span {
  font-variant-numeric: tabular-nums;
  color: var(--muted);
  font-size: 11px;
  font-weight: 400;
}
.culling-group h3 small,
.culling-group header > span {
  color: var(--muted);
  font-size: 10px;
  font-weight: 400;
}
.culling-group > p {
  margin-top: 7px;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.6;
}
.culling-photo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(195px, 1fr));
  gap: 16px;
  margin-top: 16px;
}
.culling-inspector {
  padding: 20px 18px;
  overflow: auto;
  border-left: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.culling-inspector-heading {
  display: flex;
  justify-content: space-between;
  gap: 10px;
}
.culling-inspector-heading h3 {
  font-size: 12px;
}
.culling-inspector-heading span {
  font-size: 11px;
  color: var(--accent);
}
.culling-inspected-name {
  font-size: 12px;
  font-weight: 400;
  overflow-wrap: anywhere;
}
.culling-score {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 5px 0;
}
.culling-score strong {
  font-size: 38px;
  font-weight: 400;
  letter-spacing: -1.5px;
  font-variant-numeric: tabular-nums;
}
.culling-score span {
  color: var(--muted);
  line-height: 1.7;
  font-size: 10px;
}
.culling-metrics {
  margin: 0;
  display: grid;
  gap: 12px;
  font-size: 11px;
}
.culling-metrics > div {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.culling-metrics dt {
  color: var(--muted);
}
.culling-metrics dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
.culling-flags {
  list-style: none;
  padding: 10px 0;
  margin: 0;
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
  display: grid;
  gap: 8px;
  font-size: 11px;
}
.culling-inspector p {
  font-size: 11px;
  line-height: 1.8;
  color: var(--muted);
}
.culling-inspector > button {
  font-size: 11px;
}
.culling-inspector-foot {
  margin-top: auto;
  display: grid;
  gap: 12px;
  padding-top: 20px;
}
.culling-inspector-foot small {
  color: var(--muted);
  font-size: 10px;
}
.culling-footer {
  border-top: 1px solid var(--border);
  padding: 14px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.culling-footer > div {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 12px;
}
.culling-footer strong {
  font-size: 12px;
  font-weight: 500;
}
.culling-footer span {
  font-size: 11px;
  color: var(--muted);
}
.culling-footer small {
  flex-basis: 100%;
  font-size: 10px;
  color: var(--muted);
}
@media (max-width: 1000px) {
  .culling-workspace {
    grid-template-columns: minmax(0, 1fr) 210px;
  }
  .culling-photo-grid {
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 12px;
  }
  .culling-context {
    min-width: 130px;
  }
  .culling-stage {
    padding: 6px 14px 16px;
  }
}
@media (max-width: 720px) {
  .dialog.culling-dialog {
    max-width: calc(100vw - 12px);
    height: calc(100dvh - 12px);
    max-height: calc(100dvh - 12px);
  }
  .culling-workspace {
    display: block;
    overflow: auto;
  }
  .culling-stage {
    overflow: visible;
  }
  .culling-inspector {
    border-left: 0;
    border-top: 1px solid var(--border);
    overflow: visible;
  }
  .culling-score {
    display: none;
  }
  .culling-inspector-foot {
    padding-top: 0;
  }
  .culling-toolbar {
    padding: 10px 12px;
    gap: 8px;
  }
  .culling-context {
    flex-basis: 100%;
  }
  .culling-history {
    flex: 1;
    min-width: 0;
  }
  .culling-history select {
    width: 100%;
    min-width: 0;
    flex: 1;
  }
  .culling-history {
    white-space: nowrap;
  }
  .culling-run-bar {
    padding: 10px 12px;
  }
  .culling-setup {
    padding: 14px;
  }
  .culling-scope-heading {
    align-items: start;
  }
  .culling-scope-heading h3 span {
    display: block;
    margin: 5px 0 0;
  }
  .culling-footer {
    padding: 10px 12px;
    flex-wrap: wrap;
  }
  .culling-footer small {
    display: none;
  }
  .culling-footer > button {
    width: 100%;
  }
  .culling-photo-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .culling-scope-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
