<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import { api } from "../api/client";
import { useWorkspace } from "../stores/workspace";
import { useEditor } from "../stores/editor";
import { useTasks } from "../stores/tasks";
import Modal from "./Modal.vue";
import Icon from "./Icon.vue";
const emit = defineEmits<{ close: []; submitted: [] }>();
const ws = useWorkspace(),
  editor = useEditor(),
  tasks = useTasks();
const format = ref<"JPEG" | "PNG">("JPEG"),
  quality = ref(95),
  busy = ref(false),
  error = ref(""),
  choice = ref<"save" | "saved">("save");
const selected = computed(() =>
  ws.selection.length
    ? ws.selectedPhotos
    : ws.photoId && ws.photoCache[ws.photoId]
      ? [ws.photoCache[ws.photoId]!]
      : [],
);
const dirty = computed(() =>
  selected.value.some(
    (p) => editor.documents[p.id]?.dirty || editor.documents[p.id]?.recovery,
  ),
);
const preparation = shallowRef<{
  projectId: string;
  photos: { id: string; saveDraft: boolean; revisionId: string | null }[];
  format: "JPEG" | "PNG";
  quality: number;
} | null>(null);
const pending = shallowRef<{
  projectId: string;
  items: { photoId: string; revisionId: string }[];
  format: "JPEG" | "PNG";
  quality: number;
  key: string;
} | null>(null);
async function submit() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    if (!pending.value) {
      if (!preparation.value) {
        const photos = selected.value.map(p => ({ id: p.id,
          saveDraft: choice.value === "save" && !!editor.documents[p.id]?.dirty,
          revisionId: null as string | null }));
        if (!photos.length || photos.length > 20)
          throw new Error("请选择 1–20 张照片后导出。");
        if (choice.value === "save" && photos.some(p => editor.documents[p.id]?.recovery))
          throw new Error(
            "存在待确认的恢复草稿，请先在画布中处理，或选择导出正式版本。",
          );
        preparation.value = { projectId: ws.projectId, photos, format: format.value, quality: quality.value };
      }
      const prepared = preparation.value;
      for (const p of prepared.photos) {
        if (p.revisionId) continue;
        if (p.saveDraft) {
          const revision = await editor.saveRevision(p.id);
          if (!revision)
            throw new Error("有草稿尚未保存，请先处理保存错误或冲突。");
          // Keep each receipt even if a later photo fails. Another window may
          // advance the current pointer before preparation or retry finishes.
          p.revisionId = revision.id;
        } else {
          const fresh = await api.photo(p.id);
          ws.cache(fresh);
          if (!fresh.currentRevisionId)
            throw new Error(`${fresh.displayName} 尚未完成解码。`);
          p.revisionId = fresh.currentRevisionId;
        }
      }
      pending.value = {
        projectId: prepared.projectId,
        items: prepared.photos.map(p => ({ photoId: p.id, revisionId: p.revisionId! })),
        format: prepared.format, quality: prepared.quality,
        key: crypto.randomUUID(),
      };
    }
    const request = pending.value;
    const batch = await api.export(
      request.projectId, request.items, request.format, request.quality, request.key,
    );
    tasks.addBatch(batch);
    emit("submitted");
    emit("close");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <Modal title="导出照片" :locked="busy" @close="emit('close')"
    ><div class="dialog-body">
      <p>
        已选 <strong>{{ preparation ? preparation.photos.length : selected.length }}</strong> 张照片 · 完整分辨率导出
      </p>
      <label class="field"
        >文件格式<select v-model="format" :disabled="busy || !!preparation">
          <option value="JPEG">JPEG · 白色背景</option>
          <option value="PNG">PNG · 保留透明</option>
        </select></label
      ><label v-if="format === 'JPEG'" class="field"
        >JPEG 质量<input
          v-model.number="quality"
          type="number"
          min="1"
          max="100"
          :disabled="busy || !!preparation"
      /></label>
      <fieldset v-if="dirty" :disabled="busy || !!preparation">
        <legend>选集中有未保存的修改</legend>
        <label class="radio-line"
          ><input
            v-model="choice"
            type="radio"
            value="save"
          />先保存草稿，再导出</label
        ><label class="radio-line"
          ><input
            v-model="choice"
            type="radio"
            value="saved"
          />只导出正式版本，保留草稿</label
        >
      </fieldset>
      <p class="muted" data-testid="export-alpha-note">{{ format === 'JPEG' ? 'JPEG 不保留透明；透明区域会合成为白色背景。' : 'PNG 保留透明背景，照片中的棋盘格不会写入文件。' }}</p>
      <p class="muted">
        提交时锁定每张照片的版本，后续编辑不会改变此次导出内容。
      </p>
      <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
    </div>
    <footer class="dialog-actions">
      <button :disabled="busy" @click="emit('close')">取消</button
      ><button
        class="primary"
        :disabled="
          busy || !ws.connected || (!preparation && (selected.length < 1 || selected.length > 20))
        "
        @click="submit"
      >
        <Icon
          :name="busy ? 'LoaderCircle' : 'Download'"
          :class="{ spin: busy }"
        />{{ pending ? "重试相同导出请求" : preparation ? "重试准备导出" : "开始导出" }}
      </button>
    </footer></Modal
  >
</template>
