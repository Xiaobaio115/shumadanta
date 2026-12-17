<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useWorkspace } from "./stores/workspace";
import { useEditor } from "./stores/editor";
import { useTasks } from "./stores/tasks";
import { useUi } from "./stores/ui";
import {
  isNativeDesktop,
  isNativeImagePath,
  nativeImport,
  pickNativeImages,
  subscribeNativeDrop,
} from "./platform/native";
import Notifications from "./components/Notifications.vue";
import Modal from "./components/Modal.vue";
import Icon from "./components/Icon.vue";
const workspace = useWorkspace(),
  editor = useEditor(),
  tasks = useTasks(),
  ui = useUi(),
  route = useRoute();
const theme = computed(() => (route.name === "studio" ? "dark" : "light"));
// Global confirmation dialogs cannot outlive the page that requested them.
watch(() => route.fullPath, () => {
  if (!ui.dialog) return;
  ui.answer("cancel");
  ui.notice = "页面已切换，未执行尚未确认的操作。";
}, { flush: "sync" });
const dragActive = ref(false);
let timer: ReturnType<typeof setInterval>;
let unsubscribeNative: (() => void) | undefined;
function unload(event: BeforeUnloadEvent) {
  if (Object.values(editor.documents).some((doc) => doc.dirty)) {
    event.preventDefault();
    event.returnValue = "";
  }
}
async function importNative(paths: string[]) {
  const images = paths.filter(isNativeImagePath);
  if (!images.length) {
    ui.error = "请拖入 JPEG、PNG 或 RAW 照片。";
    return;
  }
  if (images.length > 20) {
    ui.error = "每次最多导入 20 张照片，请分批拖入。";
    return;
  }
  try {
    let projectId = workspace.projectId;
    if (!projectId) {
      if (!workspace.projects.length) await workspace.connect();
      const reusable = workspace.projects.find(
        (project) => project.name === "桌面导入",
      );
      projectId = reusable ? reusable.id : (await workspace.create("桌面导入")).id;
    }
    const result = await nativeImport(projectId, images, "桌面导入");
    result.ingestJobIds.forEach((id) => tasks.add(id));
    workspace.importResults = [
      ...result.rejected.map((item) => ({
        name: item.name ?? item.filename ?? "文件",
        message: item.message ?? item.reason ?? item.code ?? "未能导入",
        failed: true,
      })),
      ...result.photoIds.map((id, index) => ({
        name: images[index]?.split(/[\\/]/).pop() ?? id,
        photoId: id,
        message: "已接收，等待图像引擎解码。",
        failed: false,
      })),
    ];
    await workspace.loadPhotos();
    if (result.rejected.length)
      ui.error = `${result.rejected.length} 张照片未能导入，详情见导入结果。`;
    else ui.notice = `已导入 ${result.photoIds.length} 张照片，正在生成缩略图。`;
  } catch (error) {
    ui.fail(error);
  }
}
async function openNative() {
  if (!isNativeDesktop()) return;
  try {
    await importNative(await pickNativeImages());
  } catch (error) {
    ui.fail(error);
  }
}
function keydown(event: KeyboardEvent) {
  if (
    (event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === "o" &&
    isNativeDesktop()
  ) {
    event.preventDefault();
    void openNative();
  }
}
onMounted(async () => {
  editor.init();
  void workspace.connect();
  timer = setInterval(() => void workspace.checkHealth(), 10000);
  window.addEventListener("beforeunload", unload);
  window.addEventListener("studio:open-files", openNative as EventListener);
  window.addEventListener("keydown", keydown);
  if (isNativeDesktop()) {
    unsubscribeNative = await subscribeNativeDrop({
      onActive: (active) => (dragActive.value = active),
      onDrop: (paths) => void importNative(paths),
    });
  }
});
onBeforeUnmount(() => {
  clearInterval(timer);
  tasks.stop();
  window.removeEventListener("beforeunload", unload);
  window.removeEventListener("studio:open-files", openNative as EventListener);
  window.removeEventListener("keydown", keydown);
  unsubscribeNative?.();
});
</script>
<template>
  <div class="application" :data-theme="theme">
    <RouterView />
    <div v-if="dragActive" class="native-drop-overlay" aria-live="polite">
      <div class="native-drop-card">
        <Icon name="Upload" :size="34" />
        <strong>松开导入照片</strong>
        <span>JPEG / PNG / RAW · 每批最多 20 张</span>
      </div>
    </div>
    <Notifications v-if="route.name !== 'studio' && route.name !== 'creative'" />
    <Modal
      v-if="ui.dialog"
      :title="ui.dialog.title"
      @close="ui.answer('cancel')"
      ><p class="dialog-copy">{{ ui.dialog.message }}</p>
      <footer class="dialog-actions">
        <button
          v-for="choice in ui.dialog.choices"
          :key="choice.id"
          :class="{ primary: choice.primary }"
          @click="ui.answer(choice.id)"
        >
          {{ choice.label }}
        </button>
      </footer></Modal
    >
  </div>
</template>
