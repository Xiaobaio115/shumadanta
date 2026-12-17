<script setup lang="ts">
import { computed, onScopeDispose, ref } from "vue";
import { useWorkspace } from "../stores/workspace";
import { useEditor } from "../stores/editor";
import { useBatchColor } from "../stores/batch-color";
import { parseColorPreset, type ColorPreset } from "../domain/color-preset";
import { colorFields } from "../domain/recipe";
import { artifactUrl } from "../api/client";
import Modal from "./Modal.vue";
const emit = defineEmits<{ close: []; inspect: [id: string, event: MouseEvent] }>();
const ws = useWorkspace(), editor = useEditor(), batch = useBatchColor();
const source = ref<"CURRENT" | "FILE">("CURRENT"), fileText = ref(""), fileName = ref(""), filePreset = ref<ColorPreset>();
const fileError = ref(""), loading = ref(false); let fileEpoch = 0;
onScopeDispose(() => { fileEpoch++; });
const ready = computed(() => !batch.running && !loading.value && ws.selection.length > 0 && ws.selection.length <= 20 &&
  (source.value === "FILE" ? !!filePreset.value : editor.canEdit && ws.selection.some(id => id !== editor.active?.photo.id)));
const finished = computed(() => batch.current?.items.filter(i => !["PENDING", "CHECKING"].includes(i.status)).length ?? 0);
const labels = { PENDING: "排队中", CHECKING: "复核中", APPLIED: "草稿已生成", UNCHANGED: "参数相同", SOURCE: "参考照片", REVIEW: "待复核" };
async function load(event: Event) {
  const input = event.target as HTMLInputElement, file = input.files?.[0]; input.value = ""; if (!file) return;
  const epoch = ++fileEpoch; loading.value = true; fileError.value = ""; fileText.value = ""; filePreset.value = undefined;
  try {
    if (file.size > 1024 * 1024) throw new Error("调色预设不能超过1 MiB。");
    const text = await file.text(), preset = parseColorPreset(text); if (epoch !== fileEpoch) return;
    fileText.value = text; filePreset.value = preset; fileName.value = file.name; source.value = "FILE";
  } catch (e) { if (epoch === fileEpoch) fileError.value = e instanceof Error ? e.message : "无法读取预设。"; }
  finally { if (epoch === fileEpoch) loading.value = false; }
}
async function start() {
  if (!ready.value) return;
  if (source.value === "FILE") await batch.start([...ws.selection], fileText.value, "FILE", null, fileName.value);
  else await batch.startCurrent([...ws.selection]);
}
function inspect(id: string, event: MouseEvent) { emit("inspect", id, event); emit("close"); }
</script>
<template>
  <Modal title="批量调色" wide @close="emit('close')">
    <div class="batch-color" data-testid="batch-color">
      <p class="muted">将同一套色彩参数应用到选中照片，保留每张照片的构图、人物选区和图层。结果立即进入草稿，检查后再保存。</p>
      <fieldset :disabled="batch.running || loading" class="batch-color-options">
        <legend>{{ batch.current ? '下一批预设' : '选择预设来源' }}</legend>
        <label><input v-model="source" type="radio" value="CURRENT" name="batch-color-source" /> 当前照片调色</label>
        <label><input v-model="source" type="radio" value="FILE" name="batch-color-source" /> 外部调色预设</label>
        <p v-if="source === 'CURRENT'" class="muted">使用当前草稿中的基础调色、曲线、HSL、分级、LUT、暗角和颗粒。参考照片本身保持原样。</p>
        <label v-else class="preset-upload">载入预设文件<input aria-label="批量载入调色预设" type="file" accept=".json,application/json" @change="load" /><span v-if="filePreset">{{ filePreset.name }} · {{ fileName }}{{ filePreset.advancedColor?.lut ? ' · 含内嵌 LUT' : '' }}</span></label>
      </fieldset>
      <p v-if="fileError || batch.error" role="alert">{{ fileError || batch.error }}</p>
      <p v-if="batch.storageError" role="alert">批次记录未能写入本机存储，后续照片暂停应用。请释放空间后检查并重试。</p>
      <section v-if="batch.current" aria-label="逐图调色结果" class="batch-color-results">
        <header><strong>{{ batch.current.snapshot.preset.name }}</strong><span role="status">{{ batch.running ? '处理中' : '本次处理结束' }} · {{ finished }}/{{ batch.current.items.length }}</span></header>
        <details class="frozen-preset"><summary>查看本批固定参数与资源</summary>
          <p>{{ batch.current.snapshot.origin === 'FILE' ? batch.current.snapshot.fileName : '当前照片的参数快照' }}</p>
          <dl><template v-for="field in colorFields" :key="field.key"><dt>{{ field.label }}</dt><dd>{{ batch.current.snapshot.preset.colorNodes[0]?.params[field.key] ?? 0 }}</dd></template></dl>
          <p>基础调色：{{ batch.current.snapshot.preset.colorNodes[0]?.enabled ? '启用' : '停用' }}；专业调色：{{ batch.current.snapshot.preset.advancedColor?.enabled ? '启用' : '停用' }}。</p>
          <p v-if="batch.current.snapshot.preset.advancedColor?.lut">LUT：{{ batch.current.snapshot.preset.advancedColor.lut.title }} · {{ batch.current.snapshot.preset.advancedColor.lut.size }}³ · 强度 {{ Math.round(batch.current.snapshot.preset.advancedColor.lut.amount * 100) }}%</p>
          <p>预设 SHA-256：<code>{{ batch.current.snapshot.contentSha256 }}</code></p>
          <p v-if="batch.current.snapshot.lutSha256">内嵌 LUT SHA-256：<code>{{ batch.current.snapshot.lutSha256 }}</code></p>
          <p v-if="batch.current.snapshot.fileSha256">导入文件 SHA-256：<code>{{ batch.current.snapshot.fileSha256 }}</code></p>
        </details>
        <progress :value="finished" :max="batch.current.items.length" aria-label="批量调色处理进度" />
        <ol>
          <li v-for="item in batch.current.items" :key="item.photoId" :data-photo-id="item.photoId" :data-status="item.status">
            <img v-if="ws.photoCache[item.photoId]?.thumbnailArtifactId" :src="artifactUrl(ws.photoCache[item.photoId]!.thumbnailArtifactId)" alt="" />
            <div class="batch-color-item"><strong>{{ item.name }}</strong><span>{{ labels[item.status] }}</span><p>{{ item.message }}</p>
              <p v-if="editor.documents[item.photoId]?.conflict" class="inline-error">版本冲突，请打开照片复核。</p>
              <p v-else-if="editor.documents[item.photoId]?.previewError" class="inline-error">{{ editor.documents[item.photoId]?.previewError }}</p>
              <p v-if="editor.documents[item.photoId]?.storageError" class="inline-error">草稿尚未安全存储，请保持窗口打开。</p>
            </div>
            <div class="batch-color-item-actions"><button v-if="item.status === 'REVIEW'" :disabled="batch.running" @click="batch.retry(item.photoId)">按当前版本重试</button><button @click="inspect(item.photoId, $event)">检查照片</button></div>
          </li>
        </ol>
      </section>
      <p class="muted">开始时固定1–20张选集和完整预设内容，含 LUT 数值。已有草稿、版本冲突或读取失败的照片列为待复核。关闭面板仍继续；重试只处理所选失败项。</p>
      <footer class="dialog-actions"><button v-if="batch.running" :disabled="batch.stopRequested" @click="batch.stop">{{ batch.stopRequested ? '当前照片结束后停止' : '停止后续照片' }}</button><button v-else class="primary" :disabled="!ready" data-testid="batch-color-start" @click="start">为选中 {{ ws.selection.length }} 张生成草稿</button><button @click="emit('close')">关闭</button></footer>
    </div>
  </Modal>
</template>
<style scoped>
.batch-color { display:grid; gap:12px; padding:18px 20px 0; }
.batch-color > p { margin:0; line-height:1.6; font-size:12px; }
.batch-color .dialog-actions { margin:0 -20px; }
.batch-color-options { display:flex; flex-wrap:wrap; gap:12px 24px; border:1px solid var(--border); border-radius:6px; padding:12px; }
.batch-color-options legend { font-size:12px; padding:0 5px; }
.batch-color-options label { display:flex; align-items:center; gap:6px; font-size:12px; }
.batch-color-options p { width:100%; margin:0; font-size:11px; line-height:1.6; }
.batch-color-options .preset-upload { width:100%; flex-wrap:wrap; }
.preset-upload input { min-width:0; max-width:100%; font-size:11px; }
.batch-color-results header { display:flex; justify-content:space-between; gap:12px; font-size:12px; }
.batch-color-results progress { width:100%; height:6px; accent-color:var(--accent); }
.batch-color-results ol { list-style:none; padding:0; margin:8px 0; max-height:min(270px,32dvh); overflow:auto; }
.batch-color-results li { display:grid; grid-template-columns:42px minmax(0,1fr) auto; align-items:center; gap:12px; padding:10px 0; border-bottom:1px solid var(--border); }
.batch-color-results li > img { width:42px; height:52px; object-fit:cover; border-radius:4px; }
.batch-color-item { grid-column:2; min-width:0; }
.batch-color-item strong { display:block; overflow-wrap:anywhere; font-size:12px; }
.batch-color-item span, .batch-color-item p { color:var(--muted); font-size:11px; line-height:1.5; }
.batch-color-item p { margin:5px 0 0; }
.batch-color-item-actions { display:grid; gap:6px; }
.batch-color-item-actions button { font-size:11px; }
.frozen-preset { font-size:11px; padding:10px 0; }
.frozen-preset summary { cursor:pointer; }
.frozen-preset p { line-height:1.5; margin:8px 0; }
.frozen-preset code { overflow-wrap:anywhere; }
.frozen-preset dl { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:6px; }
.frozen-preset dd { margin:0; }
@media(max-width:650px) { .batch-color-results li { grid-template-columns:32px minmax(0,1fr); }.batch-color-item-actions { grid-column:2; display:flex; flex-wrap:wrap; }.frozen-preset dl { grid-template-columns:repeat(2,minmax(0,1fr)); } }
</style>
