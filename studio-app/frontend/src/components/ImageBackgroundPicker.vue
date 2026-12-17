<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from "vue";
import { artifactUrl } from "../api/client";
import { useImageBackground } from "../stores/image-background";
import { useEditor } from "../stores/editor";
import { useWorkspace } from "../stores/workspace";
const props = withDefaults(defineProps<{ foregroundMaskId: string; simple?: boolean }>(), {simple:false});
const background = useImageBackground(), editor = useEditor(), workspace = useWorkspace();
const current = computed(() => editor.active?.draft.background);
const disabled = computed(() => !editor.canEdit || !background.ready || !props.foregroundMaskId);
watch(() => workspace.projectId, () => { void background.refresh(); }, {immediate:true});
watch(() => props.foregroundMaskId, () => background.cancelPending(), {flush:"sync"});
onBeforeUnmount(() => background.cancelPending());
function upload(event: Event) { const input=event.target as HTMLInputElement, file=input.files?.[0]; input.value=""; if(file) void background.importFile(file,props.foregroundMaskId); }
function position(event: Event, key: "positionX" | "positionY") { background.position(key,(event.target as HTMLInputElement).valueAsNumber); }
</script>
<template>
  <section class="image-background-picker" aria-label="图片背景">
    <div class="background-source-heading"><strong>图片背景</strong><button :disabled="background.loading" @click="background.refresh">刷新</button></div>
    <p v-if="!background.ready" role="status">图片背景处理服务尚未就绪。</p>
    <div class="background-source-grid" aria-label="当前项目背景素材">
      <button v-for="source in background.sources" :key="source.photoId" :disabled="disabled" :aria-label="'使用背景：'+source.displayName" :aria-pressed="current?.mode==='IMAGE' && current.backgroundBlobId===source.blobId" @click="background.select(source,foregroundMaskId)">
        <img v-if="source.thumbnailArtifactId" :src="artifactUrl(source.thumbnailArtifactId)" alt="" loading="lazy"/><span>{{source.displayName}}</span>
      </button>
    </div>
    <p v-if="!background.loading && !background.sources.length">导入一张JPEG或PNG作为背景。</p>
    <label class="background-import">{{background.importing?'正在导入…':'导入背景图片'}}<input type="file" accept=".jpg,.jpeg,.png" aria-label="导入背景图片" :disabled="disabled || background.importing || workspace.importBusy" @change="upload"/></label>
    <template v-if="!simple && current?.mode==='IMAGE'">
      <label v-for="axis in (['positionX','positionY'] as const)" :key="axis" class="background-position"><span>{{axis==='positionX'?'水平焦点':'垂直焦点'}}</span><input type="range" :aria-label="axis==='positionX'?'背景水平焦点':'背景垂直焦点'" min="0" max="1" step=".01" :value="current[axis]" :disabled="disabled" @input="position($event,axis)"/><output>{{Math.round(current[axis]*100)}}%</output></label>
    </template>
    <p class="mask-hint">{{simple?'选择后自动居中铺满。':'背景按原图比例铺满，焦点控制多余区域的裁切。'}}</p>
    <p v-if="background.message" role="status">{{background.message}}</p>
  </section>
</template>
<style scoped>
.image-background-picker{display:grid;gap:10px;padding-block:12px;font-size:12px;min-width:0}.background-source-heading{display:flex;align-items:center;justify-content:space-between}.background-source-heading button{font-size:11px;padding:3px 7px}.background-source-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(72px,1fr));gap:8px;max-height:220px;overflow-y:auto}.background-source-grid button{padding:3px;min-width:0;text-align:left;background:transparent;border:1px solid transparent;border-radius:5px}.background-source-grid button[aria-pressed=true]{border-color:var(--accent,#d8a563)}.background-source-grid img{width:100%;height:62px;object-fit:cover;border-radius:3px}.background-source-grid span{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:10px}.background-import{display:flex;flex-wrap:wrap;gap:7px;align-items:center}.background-import input{max-width:100%;font-size:11px}.background-position{display:grid;grid-template-columns:54px 1fr 34px;gap:6px;align-items:center}.background-position input{width:100%;min-width:0}p{margin:0;line-height:1.6;opacity:.8}
</style>
