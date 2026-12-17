<script setup lang="ts">
import { computed, ref } from "vue";
import { useWorkspace } from "../stores/workspace";
import { useEditor } from "../stores/editor";
import { useBatchBeauty } from "../stores/batch-beauty";
import { BEAUTY_PRESETS, type BeautyLevel } from "../domain/beauty";
import { artifactUrl } from "../api/client";
import Modal from "./Modal.vue";
const emit = defineEmits<{ close: []; inspect: [id: string, event: MouseEvent] }>();
const ws = useWorkspace(), editor = useEditor(), batch = useBatchBeauty();
const level = ref<BeautyLevel>(batch.current?.preset.id ?? "NATURAL"), strength = ref(batch.current?.strength ?? 100);
const ready = computed(() => !batch.running && batch.available && ws.selection.length >= 1 && ws.selection.length <= 20 && strength.value > 0);
const finished = computed(() => batch.current?.items.filter(i => i.status === "APPLIED" || i.status === "REVIEW").length ?? 0);
function inspect(id: string, event: MouseEvent) { emit("inspect", id, event); emit("close"); }
</script>
<template>
  <Modal title="批量人像精修" wide @close="emit('close')">
    <div class="batch-beauty" data-testid="batch-beauty">
      <p class="muted">逐张定位人脸并生成独立柔肤选区。保留每张照片的调色与构图，检查效果后再保存或导出。</p>
      <fieldset :disabled="batch.running" class="batch-beauty-options">
        <legend>{{ batch.current && !batch.running ? "下一批参数" : "本批参数" }}</legend>
        <label>美颜档位<select v-model="level" aria-label="批量美颜档位"><option v-for="preset in BEAUTY_PRESETS" :key="preset.id" :value="preset.id">{{ preset.label }} · {{ preset.hint }}</option></select></label>
        <label>强度 <output>{{ strength }}%</output><input v-model.number="strength" aria-label="批量美颜强度" type="range" min="0" max="100" step="1" /></label>
      </fieldset>
      <p v-if="!batch.available" role="status">人脸定位或五官保护服务不可用，请在任务中心检查本机处理服务。</p>
      <p v-if="batch.error" role="alert">{{ batch.error }}</p>
      <p v-if="batch.storageError" role="alert">批次记录未能写入本机存储。请保持窗口打开，并逐张检查草稿存储状态。</p>
      <section v-if="batch.current" aria-label="逐图处理结果" class="batch-beauty-results">
        <header><strong>{{ batch.current.preset.label }} · {{ batch.current.strength }}%</strong><span role="status">{{ batch.running ? '处理中' : '本次处理结束' }} · {{ finished }}/{{ batch.current.items.length }}</span></header>
        <progress :value="finished" :max="batch.current.items.length" aria-label="批量人像处理进度" />
        <ol>
          <li v-for="item in batch.current.items" :key="item.photoId" :data-photo-id="item.photoId" :data-status="item.status">
            <img v-if="ws.photoCache[item.photoId]?.thumbnailArtifactId" :src="artifactUrl(ws.photoCache[item.photoId]!.thumbnailArtifactId)" alt="" />
            <div><strong>{{ item.name }}</strong><span>{{ item.status === 'APPLIED' ? '草稿已生成' : item.status === 'REVIEW' ? '待复核' : item.status === 'DETECTING' ? '定位中' : '排队中' }}</span><p>{{ item.message }}</p>
              <p v-if="editor.documents[item.photoId]?.conflict" class="inline-error">版本冲突，请打开照片复核后再保存。</p>
              <p v-else-if="editor.documents[item.photoId]?.previewError" class="inline-error">{{ editor.documents[item.photoId]?.previewError }}</p>
              <p v-if="editor.documents[item.photoId]?.storageError" class="inline-error">草稿尚未安全存储，请保持窗口打开。</p>
            </div>
            <div class="batch-beauty-item-actions"><button v-if="item.status === 'REVIEW'" :disabled="batch.running || !batch.available" @click="batch.retry(item.photoId)">按当前版本重试</button><button @click="inspect(item.photoId, $event)">检查照片</button></div>
          </li>
        </ol>
      </section>
      <p class="muted">已有草稿、柔肤层、版本冲突、定位不完整或图层不足的照片会保留原状并列为待复核。选集、档位和强度在开始时固定，最多20张；关闭面板仍继续当前批次。</p>
      <footer class="dialog-actions">
        <button v-if="batch.running" :disabled="batch.stopRequested" @click="batch.stop">{{ batch.stopRequested ? '当前照片结束后停止' : '停止后续照片' }}</button>
        <button v-else class="primary" :disabled="!ready" data-testid="batch-beauty-start" @click="batch.start([...ws.selection], level, strength)">为选中 {{ ws.selection.length }} 张生成草稿</button>
        <button @click="emit('close')">关闭</button>
      </footer>
    </div>
  </Modal>
</template>
<style scoped>
.batch-beauty { display: grid; gap: 14px; padding: 18px 20px 0; }
.batch-beauty .dialog-actions { margin: 0 -20px; }
.batch-beauty > p { margin: 0; line-height: 1.6; }
.batch-beauty-options { margin: 0; padding: 0; border: 0; display: grid; grid-template-columns: 1.4fr 1fr; gap: 20px; }
.batch-beauty-options label { display: grid; gap: 8px; font-size: 12px; }
.batch-beauty-options output { color: var(--accent); }
.batch-beauty-results > header { display: flex; justify-content: space-between; gap: 12px; }
.batch-beauty-results progress { width: 100%; height: 4px; accent-color: var(--accent); margin: 10px 0; }
.batch-beauty-results ol { padding: 0; margin: 0; list-style: none; max-height: min(320px, 38dvh); overflow: auto; }
.batch-beauty-results li { display: grid; grid-template-columns: 42px 1fr auto; align-items: center; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--border); }
.batch-beauty-results li > img { width: 42px; height: 52px; object-fit: cover; border-radius: 4px; }
.batch-beauty-results li > div:nth-last-child(2) { grid-column: 2; min-width: 0; }
.batch-beauty-results li strong { display: block; overflow-wrap: anywhere; font-size: 12px; }
.batch-beauty-results li span, .batch-beauty-results li p { color: var(--muted); font-size: 11px; line-height: 1.5; }
.batch-beauty-results li p { margin: 5px 0 0; }
.batch-beauty-item-actions { display: grid; gap: 6px; }
.batch-beauty-item-actions button { font-size: 11px; }
@media (max-width: 650px) { .batch-beauty-options { grid-template-columns: 1fr; } .batch-beauty-results li { grid-template-columns: 32px 1fr; } .batch-beauty-item-actions { grid-column: 2; display: flex; flex-wrap: wrap; } }
</style>
