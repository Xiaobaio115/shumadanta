<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from "vue";
import { useRouter } from "vue-router";
import { useWorkspace } from "../stores/workspace";
import Modal from "./Modal.vue";
import Icon from "./Icon.vue";
const emit = defineEmits<{ close: [] }>();
const props = defineProps<{
  initialFiles?: File[];
  sample?: string;
  newProject?: boolean;
}>();
const ws = useWorkspace(),
  router = useRouter();
const files = ref<File[]>(props.initialFiles ?? []),
  name = ref("未命名项目"),
  groupName = ref("本次导入"),
  error = ref(""),
  retryable = ref(false),
  busy = ref(false),
  completed = ref(false);
const fileIssues = computed(() =>
  files.value.flatMap((file) => {
    if (!file.size) return [file.name + "：文件为空，请重新选择。"];
    if (
      !/\.(jpe?g|png|dng|cr2|cr3|nef|nrw|arw|srf|sr2|orf|rw2|raf|pef|srw|raw)$/i.test(
        file.name,
      )
    )
      return [file.name + "：格式不支持，请选择 JPEG、PNG 或 RAW 文件。"];
    return [];
  }),
);
let alive = true, current = ws.projectGuard();
onBeforeUnmount(() => { alive = false; });
const active = () => alive && current();
let createdProject = false,
  importAttempted = false,
  importedPhotoId = "";
async function close() {
  if (busy.value) return;
  if (completed.value && active() && ws.projectId)
    await router.push({
      name: ws.mode,
      params: { projectId: ws.projectId },
      query: importedPhotoId ? { photoId: importedPhotoId } : {},
    });
  emit("close");
}
function pick(event: Event) {
  files.value = Array.from((event.target as HTMLInputElement).files ?? []);
  completed.value = false;
  importAttempted = false;
  retryable.value = false;
  error.value = "";
}
async function submit(retry = false) {
  if (busy.value) return;
  if (!active()) {
    error.value = "项目已切换，请关闭此窗口后在目标项目重新导入；原批次可能已接收，请先查看原项目。";
    return;
  }
  if (
    !retry &&
    !props.sample &&
    (files.value.length < 1 || files.value.length > 20)
  ) {
    error.value = "每次请选择 1–20 张 JPEG、PNG 或 RAW 照片。";
    return;
  }
  if (fileIssues.value.length) {
    error.value = "请重新选择有效照片，逐文件问题见下方。";
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    if (!ws.projectId || (props.newProject && !createdProject)) {
      const project = await ws.create(name.value || "未命名项目");
      if (!alive || ws.projectId !== project.id) return;
      current = ws.projectGuard();
      createdProject = true;
    }
    if (props.sample && !files.value.length) {
      const response = await fetch(
        `${import.meta.env.BASE_URL}samples/${props.sample}`,
      );
      if (!response.ok) throw new Error("样片读取失败。");
      const blob = await response.blob();
      if (!active()) return;
      files.value = [new File([blob], props.sample, { type: "image/png" })];
    }
    const repeatImport = retry && importAttempted;
    importAttempted = true;
    const result = await ws.importFiles(
      files.value,
      groupName.value,
      repeatImport,
    );
    if (!active()) return;
    if (!result) throw new Error("导入未提交，请重新选择照片。");
    completed.value = true;
    retryable.value = false;
    importedPhotoId = result.photoIds[0] ?? "";
  } catch (e) {
    if (active()) {
      error.value = e instanceof Error ? e.message : String(e);
      retryable.value = true;
    }
  } finally {
    if (alive && !current())
      error.value = "项目已切换，本窗口不再提交或打开照片；已接收的照片保留在原项目。";
    busy.value = false;
  }
}
</script>
<template>
  <Modal
    :title="sample ? '导入公开样片' : '导入照片'"
    :locked="busy"
    @close="close"
  >
    <div class="dialog-body">
      <label v-if="!ws.projectId || newProject" class="field"
        >项目名称<input
          v-model="name"
          maxlength="100"
          :disabled="busy || completed || createdProject"
          placeholder="为这组照片命名"
      /></label>
      <p v-else class="muted">导入至 {{ ws.currentProject?.name }}</p>
      <p v-if="sample" class="info-line">
        样片将在你确认后创建真实照片资源，所有编辑使用本机图像引擎。署名见首页样片说明。
      </p>
      <label v-else class="file-drop"
        ><Icon name="Upload" :size="28" /><strong>选择照片</strong
        ><span>JPEG / PNG / RAW · 每批最多 20 张</span
        ><input
          type="file"
          multiple
          accept=".jpg,.jpeg,.png,.dng,.cr2,.cr3,.nef,.nrw,.arw,.srf,.sr2,.raf,.rw2,.orf,.pef,.srw,.raw"
          :disabled="busy || completed"
          @change="pick"
      /></label>
      <div v-if="files.length && !completed" class="file-list">
        <div v-for="(file, i) in files" :key="`${file.name}-${i}`">
          {{ file.name
          }}<small>{{ (file.size / 1024 / 1024).toFixed(1) }} MB</small>
        </div>
      </div>
      <label class="field"
        >来源分组<input
          v-model="groupName"
          :disabled="busy || completed || (retryable && importAttempted)"
          maxlength="100"
      /></label>
      <p v-if="retryable && importAttempted" class="muted">
        重试会使用原批次的照片与分组，避免因响应丢失而重复导入。重新选文件会开始新批次，请先确认原项目的接收结果。
      </p>
      <p v-for="issue in fileIssues" :key="issue" class="inline-error">
        {{ issue }}
      </p>
      <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      <div v-if="completed" class="import-results">
        <p
          v-for="(item, index) in ws.importResults"
          :key="index"
          :class="{ 'inline-error': item.failed }"
        >
          {{ item.name }}：{{
            item.photoId && ws.photoCache[item.photoId]?.importState === "READY"
              ? "解码完成，可以编辑。"
              : item.photoId &&
                  ws.photoCache[item.photoId]?.importState === "FAILED"
                ? "解码失败，请在任务中心查看原因并重试。"
                : item.message
          }}
        </p>
      </div>
      <p v-if="ws.engineState === 'unknown'" class="muted" role="status">
        <Icon name="CircleAlert" />本机服务尚未连接，恢复连接后可导入照片。
      </p>
      <p v-else-if="ws.engineState === 'offline'" class="muted" role="status">
        <Icon
          name="CircleAlert"
        />图像引擎尚未在线，照片可接收，解码需等待引擎启动。
      </p>
    </div>
    <footer class="dialog-actions">
      <button :disabled="busy" @click="close">
        {{ completed ? "完成" : "取消" }}</button
      ><button
        v-if="!completed"
        class="primary"
        :disabled="busy || !ws.connected"
        @click="submit(retryable)"
      >
        <Icon
          :name="busy ? 'LoaderCircle' : 'Upload'"
          :class="{ spin: busy }"
        />{{ busy ? "正在提交…" : retryable ? "重试本次导入" : "导入照片" }}
      </button>
    </footer>
  </Modal>
</template>
