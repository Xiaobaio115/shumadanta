<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useWorkspace } from "../stores/workspace";
import { useEditor } from "../stores/editor";
import { useMasks } from "../stores/masks";
import { useFaceDetection } from "../stores/face-detection";
import { isPortraitDetail } from "../domain/portrait-details";
import { useTasks } from "../stores/tasks";
import { useUi } from "../stores/ui";
import { storage } from "../domain/storage";
import { inputFocused } from "../domain/overlay-transform";
import { plainNavigation, rangeKey } from "../domain/keyboard-navigation";
import KeyboardHelp from "../components/KeyboardHelp.vue";
import Notifications from "../components/Notifications.vue";
import AppHeader from "../components/AppHeader.vue";
import LibraryPanel from "../components/LibraryPanel.vue";
import InspectorPanel from "../components/InspectorPanel.vue";
import PhotoCanvas from "../components/PhotoCanvas.vue";
import CreativeTools from "../components/CreativeTools.vue";
import Filmstrip from "../components/Filmstrip.vue";
import ImportDialog from "../components/ImportDialog.vue";
import ExportDialog from "../components/ExportDialog.vue";
import TaskCenter from "../components/TaskCenter.vue";
import CullingDialog from "../components/CullingDialog.vue";
import AssistantPanel from "../components/AssistantPanel.vue";
import Modal from "../components/Modal.vue";
import Icon from "../components/Icon.vue";
const route = useRoute(),
  router = useRouter(),
  ws = useWorkspace(),
  editor = useEditor(),
  faces = useFaceDetection(),
  tasks = useTasks(),
  ui = useUi();
const isStudio = computed(() => route.name === "studio"),
  width = ref(window.innerWidth),
  viewportHeight = ref(window.innerHeight);
const showLibrary = ref(isStudio.value && window.innerWidth >= 1180),
  showInspector = ref(window.innerWidth >= 900),
  assistant = ref(false),
  focus = ref(false);
const inspector = ref<InstanceType<typeof InspectorPanel>>();
const editorElement = ref<HTMLElement>();
const workspaceElement = ref<HTMLElement>();
const keyboardHelp = ref(false);
const workspaceHeight = ref(0), creativeTrayOpen = ref(false);
let workspaceObserver: ResizeObserver | undefined;
const importing = ref(false),
  exporting = ref(false),
  taskOpen = ref(false),
  cullingOpen = ref(false),
  dropFiles = ref<File[]>([]),
  draggingFiles = ref(false);
const panelWidths = ref(storage.read("panels", { left: 224, right: 304 }));
const current = computed(() => ws.photoCache[ws.photoId]);
let routeGeneration = 0;
watch(
  () => [route.name, route.params.projectId, route.query.photoId],
  async () => {
    const generation = ++routeGeneration;
    ws.setMode(isStudio.value ? "studio" : "creative");
    const projectId =
      typeof route.params.projectId === "string" ? route.params.projectId : "";
    const initializeSelection = ws.projectId !== projectId || !ws.photoId;
    await ws.openProject(projectId);
    if (generation !== routeGeneration) return;
    const id =
      typeof route.query.photoId === "string" ? route.query.photoId : "";
    if (id) {
      if (initializeSelection && !ws.selection.length) ws.selection = [id];
      await editor.open(id);
    } else ws.photoId = "";
  },
  { immediate: true },
);
watch(
  () => current.value?.importState,
  (value) => {
    if (
      value &&
      value !== "PENDING" &&
      ws.photoId &&
      !editor.documents[ws.photoId]
    )
      void editor.open(ws.photoId);
  },
);
async function activate(id: string, event: MouseEvent | KeyboardEvent) {
  ws.select(id, event.ctrlKey || event.metaKey, event.shiftKey);
  await router.replace({
    name: ws.mode,
    params: { projectId: ws.projectId },
    query: { photoId: id },
  });
  if (width.value < 1180 && !(event instanceof KeyboardEvent)) showLibrary.value = false;
}
function importPhotos() {
  dropFiles.value = [];
  importing.value = true;
}
function drop(event: DragEvent) {
  draggingFiles.value = false;
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (files.length) {
    dropFiles.value = files;
    importing.value = true;
  }
}
async function adjustPortraitDetail(id: string) {
  const projectId = ws.projectId, photoId = ws.photoId;
  const hasDetail = () => editor.active?.draft.localAdjustments.some(layer => layer.id === id && isPortraitDetail(layer));
  if (!projectId || !photoId || !hasDetail()) return;
  try {
    await router.push({ name: "studio", params: { projectId }, query: { ...route.query, photoId } });
    // A late navigation must not select a layer in a different photo/project.
    if (route.name !== "studio" || ws.projectId !== projectId || ws.photoId !== photoId || !hasDetail()) return;
    assistant.value = false;
    focus.value = false;
    showInspector.value = true;
    const masks = useMasks();
    // Select for inspection only: select()/finishEditing() can enter painting
    // or discard pending selection work. Navigation must not touch the recipe.
    masks.editing = false;
    masks.selectedId = id;
    await nextTick();
    await inspector.value?.openPortraitDetails();
  } catch (error) { ui.fail(error); }
}
function assistantToggle() {
  assistant.value = !assistant.value;
  if (assistant.value) showInspector.value = true;
}
function resizeWindow() {
  const previous = width.value;
  width.value = window.innerWidth;
  viewportHeight.value = window.innerHeight;
  if (previous >= 1180 && width.value < 1180) showLibrary.value = false;
  if (previous >= 900 && width.value < 900) showInspector.value = false;
}
function resizePanel(event: PointerEvent, side: "left" | "right") {
  const start = event.clientX,
    initial = panelWidths.value[side],
    handle = event.currentTarget as HTMLElement;
  handle.setPointerCapture(event.pointerId);
  function move(e: PointerEvent) {
    const available =
      width.value -
      560 -
      (side === "left" ? panelWidths.value.right : panelWidths.value.left);
    panelWidths.value[side] = Math.max(
      side === "left" ? 192 : 280,
      Math.min(
        side === "left" ? 280 : 360,
        available,
        initial + (e.clientX - start) * (side === "left" ? 1 : -1),
      ),
    );
  }
  function end() {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", end);
    handle.removeEventListener("pointercancel", end);
    storage.write("panels", panelWidths.value);
  }
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}
async function navigateRegion(region: "canvas" | "tools" | "library" | "filmstrip") {
  if (region !== "canvas") focus.value = false;
  if (region === "library") showLibrary.value = true;
  if (region === "tools" && isStudio.value) showInspector.value = true;
  await nextTick();
  editorElement.value?.querySelector<HTMLElement>(`[data-workspace-region="${region}"]`)?.focus();
}
async function closePanel(side: "library" | "inspector") {
  if (side === "library") showLibrary.value = false;
  else showInspector.value = false;
  await nextTick();
  editorElement.value?.querySelector<HTMLElement>(`[data-panel-toggle="${side}"]`)?.focus();
}
function resizePanelKey(event: KeyboardEvent, side: "left" | "right") {
  if (!plainNavigation(event)) return;
  const next = rangeKey(event.key, panelWidths.value[side], side === "left" ? 192 : 280, side === "left" ? 280 : 360, 8, side === "right");
  if (next === null) return;
  event.preventDefault();
  event.stopPropagation();
  panelWidths.value[side] = next;
  storage.write("panels", panelWidths.value);
}
function keyboard(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || inputFocused(event.target))
    return;
  if (event.ctrlKey || event.metaKey) {
    if (event.key.toLowerCase() === "s") {
      event.preventDefault();
      void editor.save();
    }
    if (event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) editor.redoDraft();
      else editor.undoDraft();
    }
    if (event.key.toLowerCase() === "y") {
      event.preventDefault();
      editor.redoDraft();
    }
  }
}
onMounted(() => {
  // Both modes share one detection session; tool panels may mount/unmount freely.
  faces.attach();
  workspaceObserver = new ResizeObserver(([entry]) => {
    if (entry) workspaceHeight.value = entry.contentRect.height;
  });
  if (workspaceElement.value) workspaceObserver.observe(workspaceElement.value);
  window.addEventListener("resize", resizeWindow);
  window.addEventListener("keydown", keyboard);
});
onBeforeUnmount(() => {
  faces.detach();
  workspaceObserver?.disconnect();
  window.removeEventListener("resize", resizeWindow);
  window.removeEventListener("keydown", keyboard);
});
</script>
<template>
  <div
    ref="editorElement"
    class="editor-page"
    :class="{
      studio: isStudio,
      creative: !isStudio,
      focused: focus,
      'short-editor': viewportHeight <= 540,
      'creative-tray-open': !isStudio && !focus && creativeTrayOpen,
      'files-dragging': draggingFiles,
    }"
    :style="{
      '--left-width': `${panelWidths.left}px`,
      '--right-width': `${panelWidths.right}px`,
      '--creative-workspace-height': `${workspaceHeight}px`,
    }"
    @dragover.prevent="draggingFiles = true"
    @dragleave.self="draggingFiles = false"
    @drop.prevent="drop"
  >
    <nav class="workspace-jumps" aria-label="工作区快捷跳转">
      <button @click="navigateRegion('canvas')">跳到画布</button>
      <button @click="navigateRegion('tools')">跳到编辑工具</button>
      <button @click="navigateRegion('library')">跳到图库</button>
      <button @click="navigateRegion('filmstrip')">跳到胶片栏</button>
    </nav>
    <AppHeader
      :export-disabled="!ws.photoId && !ws.selection.length"
      @assistant="assistantToggle"
      @culling="cullingOpen = true"
      @export="exporting = true"
      @tasks="taskOpen = true"
    />
    <div class="project-bar">
      <div class="project-location">
        <button
          class="icon-button"
          aria-label="显示图库"
          data-panel-toggle="library"
          :aria-pressed="showLibrary"
          @click="showLibrary = !showLibrary"
        >
          <Icon name="PanelLeft" :size="15" /></button
        ><select
          v-if="ws.projects.length"
          aria-label="当前项目"
          :value="ws.projectId"
          @change="
            router.push({
              name: ws.mode,
              params: { projectId: ($event.target as HTMLSelectElement).value },
            })
          "
        >
          <option value="" disabled>选择项目</option>
          <option
            v-for="project in ws.projects"
            :key="project.id"
            :value="project.id"
          >
            {{ project.name }}
          </option></select
        ><span v-else>未打开项目</span
        ><Icon name="ChevronRight" :size="13" /><span
          class="current-filename"
          :title="current?.displayName"
          >{{ current?.displayName ?? "选择照片" }}</span
        ><span class="save-status"
          ><i v-if="editor.active?.dirty" class="unsaved-dot"></i
          >{{
            editor.active?.dirty ? "未保存" : editor.active ? "已保存" : ""
          }}</span
        >
      </div>
      <div class="project-actions">
        <button class="text-tool" @click="importPhotos">
          <Icon name="Upload" :size="14" />导入</button
        ><button
          class="text-tool save-action"
          :disabled="!editor.active?.dirty || !editor.canEdit"
          @click="editor.save()"
        >
          <Icon name="Check" :size="14" />{{
            editor.active?.busy ? "保存中" : "保存版本"
          }}</button
        ><button
          v-if="isStudio"
          class="icon-button"
          aria-label="显示编辑面板"
          data-panel-toggle="inspector"
          :aria-pressed="showInspector"
          @click="showInspector = !showInspector"
        >
          <Icon name="PanelRight" :size="15" />
        </button>
      </div>
    </div>
    <Notifications docked />
    <div v-if="!ws.connected" class="editor-banner">
      <Icon name="CircleAlert" :size="14" /><span
        >本机服务连接中断，草稿仍保留。请重新连接后继续。</span
      ><button @click="ws.connect">重新连接</button>
    </div>
    <div v-if="editor.active?.recovery" class="editor-banner recovery">
      <span>{{
        editor.active.recovery.basisRevisionId === editor.active.basisId
          ? "发现未保存的本机草稿。"
          : "发现旧基线的本机草稿，需要确认后恢复。"
      }}</span
      ><button @click="editor.recover(true)">恢复草稿</button
      ><button @click="editor.recover(false)">放弃草稿</button>
    </div>
    <div v-if="editor.active?.conflict" class="editor-banner conflict">
      <Icon name="CircleAlert" :size="14" /><span
        >正式版本已更新，当前草稿未被覆盖。</span
      ><button @click="editor.resolveConflict">处理版本冲突</button>
    </div>
    <div v-if="editor.active?.storageError" class="editor-banner conflict">
      浏览器无法持久保存草稿。关闭窗口前请保存正式版本。
    </div>
    <main ref="workspaceElement" class="editor-main">
      <button
        v-if="showLibrary && width < 1180 && !focus"
        class="panel-scrim"
        aria-label="关闭图库抽屉"
        @click="closePanel('library')"
      ></button
      ><LibraryPanel
        v-if="showLibrary && !focus"
        @activate="activate"
        @import="importPhotos"
        @close="closePanel('library')"
      />
      <div
        v-if="showLibrary && width >= 1180 && isStudio && !focus"
        class="panel-resizer left-resizer"
        role="separator"
        aria-label="图库面板宽度"
        aria-orientation="vertical"
        tabindex="0"
        :aria-valuenow="panelWidths.left"
        :aria-valuemin="192"
        :aria-valuemax="280"
        @pointerdown="resizePanel($event, 'left')"
        :aria-valuetext="`${panelWidths.left} 像素`"
        @keydown="resizePanelKey($event, 'left')"
      ></div>
      <PhotoCanvas
        v-model:focus="focus"
        @import="importPhotos"
        @tasks="taskOpen = true"
      />
      <div
        v-if="showInspector && width >= 1180 && isStudio && !focus"
        class="panel-resizer right-resizer"
        role="separator"
        aria-label="编辑面板宽度"
        aria-orientation="vertical"
        tabindex="0"
        :aria-valuenow="panelWidths.right"
        :aria-valuemin="280"
        :aria-valuemax="360"
        @pointerdown="resizePanel($event, 'right')"
        :aria-valuetext="`${panelWidths.right} 像素`"
        @keydown="resizePanelKey($event, 'right')"
      ></div>
      <InspectorPanel
        ref="inspector"
        v-if="isStudio && showInspector && !focus"
        v-model:assistant="assistant"
        @tasks="taskOpen = true"
        @close="closePanel('inspector')"
      />
    </main>
    <CreativeTools v-if="!isStudio && !focus" @adjust-portrait="adjustPortraitDetail" @tray-expanded="creativeTrayOpen = $event" /><Filmstrip
      v-if="!focus"
      :compact="viewportHeight <= 540"
      @activate="activate"
      @export="exporting = true"
    />
    <footer class="status-bar">
      <span class="file-metadata"
        >{{ current?.format ?? "PHOTO STUDIO"
        }}<template v-if="current?.width">
          · {{ current.width }} × {{ current.height }} px</template
        ><span v-if="editor.active"> · 预览最长边 1600 px</span></span
      >
      <div class="status-right">
        <button class="text-tool keyboard-help-trigger" @click="keyboardHelp = true"><Icon name="CircleHelp" :size="13" />键盘操作</button>
        <span class="engine-indicator"
          ><i :class="{ online: ws.engineState === 'online' }"></i
          >{{ ws.engineLabel }}</span
        ><button class="text-tool" @click="taskOpen = true">
          <Icon name="Clock" :size="13" />任务<span
            v-if="tasks.active.length"
            >{{ tasks.active.length }}</span
          >
        </button>
      </div>
    </footer>
    <div v-if="draggingFiles" class="drop-overlay">
      <Icon name="Upload" :size="32" />松开以导入照片
    </div>
    <KeyboardHelp v-if="keyboardHelp" :studio="isStudio" @close="keyboardHelp = false" />
    <CullingDialog v-if="cullingOpen" :key="ws.projectId" @close="cullingOpen = false" @handoff="cullingOpen = false" />
    <ImportDialog
      v-if="importing"
      :initial-files="dropFiles"
      @close="importing = false"
    /><ExportDialog
      v-if="exporting"
      @close="exporting = false"
      @submitted="taskOpen = true"
    /><TaskCenter v-if="taskOpen" @close="taskOpen = false" /><Modal
      v-if="assistant && !isStudio"
      title="AI 助手"
      @close="assistant = false"
      ><AssistantPanel
        @tasks="
          assistant = false;
          taskOpen = true;
        "
    /></Modal>
  </div>
</template>
