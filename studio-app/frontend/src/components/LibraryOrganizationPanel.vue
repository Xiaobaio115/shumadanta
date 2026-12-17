<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useWorkspace } from "../stores/workspace";
import type { ColorLabel, OrganizationPatch, PhotoFlag } from "../api/types";
const ws = useWorkspace();
const albumName = ref(""), rename = ref(""), confirmArchive = ref(false);
const flag = ref<PhotoFlag | "">(""), color = ref<ColorLabel | "">("");
const tag = ref(""), tagAction = ref("add"), member = ref(""), memberAction = ref("add");
const selectedAlbum = computed(() => ws.albums.find(a => a.id === ws.filters.albumId));
const commonTags = computed(() => {
  const first = ws.selectedPhotos[0]?.organization.tags ?? [];
  return first.filter(tag => ws.selectedPhotos.every(p => p.organization.tags?.includes(tag)));
});
watch(() => [ws.projectId, ws.filters.albumId, selectedAlbum.value?.name], () => {
  rename.value = selectedAlbum.value?.name ?? ""; confirmArchive.value = false;
});
// A successful request may belong to an older draft or project visit.
// Synchronous generations also detect edits/navigation away and back in one tick.
let albumDraft = 0, organizationDraft = 0, alive = true;
watch(albumName, () => { albumDraft++; }, { flush: "sync" });
watch(() => [flag.value, color.value, tag.value, tagAction.value, member.value, memberAction.value],
  () => { organizationDraft++; }, { flush: "sync" });
watch(() => ws.selection.slice(), () => { organizationDraft++; }, { flush: "sync" });
onBeforeUnmount(() => { alive = false; });
watch(() => ws.projectId, () => {
  albumDraft++; organizationDraft++;
  albumName.value = ""; flag.value = ""; color.value = ""; tag.value = ""; member.value = "";
}, { flush: "sync" });
const hasChange = computed(() => !!(flag.value || color.value || tag.value.trim() || member.value));
async function create() {
  const submitted = albumDraft;
  if (await ws.createAlbum(albumName.value) && alive && submitted === albumDraft) albumName.value = "";
}
async function apply() {
  const submitted = organizationDraft;
  const patch: OrganizationPatch = {};
  if (flag.value) patch.flag = flag.value;
  if (color.value) patch.colorLabel = color.value;
  if (tag.value.trim()) patch[tagAction.value === "add" ? "addTags" : "removeTags"] = [tag.value.trim()];
  if (member.value) patch[memberAction.value === "add" ? "addAlbumIds" : "removeAlbumIds"] = [member.value];
  if (hasChange.value && await ws.organizeSelection(patch) && alive && submitted === organizationDraft) {
    flag.value = ""; color.value = ""; tag.value = ""; member.value = "";
  }
}
</script>
<template>
  <details class="library-organizer">
    <summary>相册管理</summary>
    <form class="library-stack" @submit.prevent="create">
      <label class="field compact-field">新相册名称<input v-model="albumName" maxlength="100" placeholder="例如：秋日人像精选" /></label>
      <button :disabled="ws.organizationBusy || !albumName.trim()">新建相册</button>
    </form>
    <form v-if="selectedAlbum" class="library-stack" @submit.prevent="ws.updateAlbum(selectedAlbum, {name: rename.trim()})">
      <label class="field compact-field">相册新名称<input v-model="rename" maxlength="100" /></label>
      <div class="library-actions">
        <button :disabled="ws.organizationBusy || !rename.trim() || rename.trim() === selectedAlbum.name">重命名</button>
        <button type="button" :disabled="ws.organizationBusy" @click="confirmArchive = !confirmArchive">归档相册</button>
      </div>
      <div v-if="confirmArchive" class="library-stack" role="group" aria-label="确认归档相册">
        <p class="hint">归档“{{ selectedAlbum.name }}”将移除相册关联，照片仍保留在图库。</p>
        <button type="button" :disabled="ws.organizationBusy" @click="ws.updateAlbum(selectedAlbum, {archived: true})">确认归档</button>
      </div>
    </form>
    <p class="hint">相册整理保存在项目中。磁盘文件夹同步尚未接入。</p>
  </details>
  <details class="library-organizer">
    <summary>整理选中照片 · {{ ws.selection.length }}</summary>
    <form class="library-stack" @submit.prevent="apply">
      <p class="hint">Ctrl 点击多选，Shift 点击连续选择。筛选后仍保留选集，每批最多100张。</p>
      <p v-if="commonTags.length" class="hint">共有标签：{{ commonTags.join("、") }}</p>
      <label class="field compact-field">设置旗标<select v-model="flag" aria-label="设置旗标"><option value="">保持旗标</option><option value="PICK">精选</option><option value="REJECT">淘汰</option><option value="NONE">清除旗标</option></select></label>
      <label class="field compact-field">设置色标<select v-model="color" aria-label="设置色标"><option value="">保持色标</option><option value="RED">红色</option><option value="YELLOW">黄色</option><option value="GREEN">绿色</option><option value="BLUE">蓝色</option><option value="PURPLE">紫色</option><option value="NONE">清除色标</option></select></label>
      <label class="field compact-field">照片标签<input v-model="tag" maxlength="40" placeholder="输入一个标签" /></label>
      <select v-model="tagAction" aria-label="标签操作"><option value="add">添加此标签，保留已有标签</option><option value="remove">移除此标签</option></select>
      <label class="field compact-field">目标相册<select v-model="member" aria-label="目标相册"><option value="">保持相册</option><option v-for="album in ws.albums" :key="album.id" :value="album.id">{{ album.name }}</option></select></label>
      <select v-model="memberAction" aria-label="相册操作"><option value="add">加入相册</option><option value="remove">移出相册</option></select>
      <button :disabled="ws.organizationBusy || !ws.selection.length || ws.selection.length > 100 || !hasChange">{{ ws.organizationBusy ? "正在保存…" : `保存整理 · ${ws.selection.length} 张` }}</button>
      <button type="button" class="text-tool" :disabled="ws.organizationBusy || !ws.selection.length" @click="ws.selection = []">清空选集</button>
    </form>
  </details>
</template>
