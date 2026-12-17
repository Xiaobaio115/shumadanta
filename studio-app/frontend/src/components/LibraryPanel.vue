<script setup lang="ts">
import { onBeforeUnmount, watch } from "vue";
import { useWorkspace } from "../stores/workspace";
import ThumbnailCell from "./ThumbnailCell.vue";
import { navigateThumbnails } from "../domain/photo-navigation";
import Icon from "./Icon.vue";
import LibraryOrganizationPanel from "./LibraryOrganizationPanel.vue";
const emit = defineEmits<{
  activate: [id: string, event: MouseEvent | KeyboardEvent];
  import: [];
  close: [];
}>();
const ws = useWorkspace();
let timer: ReturnType<typeof setTimeout>;
function clearFilters() {
  Object.assign(ws.filters, {q: "", favorite: "", minRating: "", format: "", processingState: "", importGroupId: "", flag: "", colorLabel: "", tag: "", albumId: ""});
}
watch(
  () => JSON.stringify(ws.filters),
  () => {
    clearTimeout(timer);
    timer = setTimeout(() => void ws.loadPhotos(), 250);
  },
);
onBeforeUnmount(() => clearTimeout(timer));
function keys(event: KeyboardEvent) {
  navigateThumbnails(event, ws.photos, (id, source) => emit("activate", id, source));
}

</script>
<template>
  <aside class="library-panel" data-workspace-region="library" tabindex="-1" aria-label="图库" @keydown="keys">
    <div class="panel-heading">
      <h2>图库</h2>
      <button class="icon-button" aria-label="收起图库" @click="emit('close')">
        <Icon name="PanelLeft" :size="15" />
      </button>
    </div>
    <div class="library-filters">
      <button
        class="library-category"
        :class="{ active: !Object.entries(ws.filters).some(([key, value]) => key !== 'sort' && value) }"
        @click="clearFilters"
      >
        <Icon name="FolderOpen" />全部照片<span
          >{{ ws.photos.length }}{{ ws.nextCursor ? "+" : "" }}</span
        ></button
      ><button
        class="library-category"
        :class="{ active: ws.filters.favorite === 'true' }"
        @click="ws.filters.favorite = ws.filters.favorite ? '' : 'true'"
      >
        <Icon name="Heart" />收藏</button
      ><label class="field compact-field"
        >来源分组<select v-model="ws.filters.importGroupId">
          <option value="">所有导入</option>
          <option
            v-for="group in ws.groups[ws.projectId] ?? []"
            :key="group.id"
            :value="group.id"
          >
            {{ group.name }}
          </option>
        </select></label
      ><label class="search-field"
        ><Icon name="Search" :size="14" /><input
          v-model="ws.filters.q"
          placeholder="搜索照片"
          aria-label="搜索照片"
      /></label>
      <label class="field compact-field">相册<select v-model="ws.filters.albumId" aria-label="筛选相册">
        <option value="">所有相册</option><option v-for="album in ws.albums" :key="album.id" :value="album.id">{{ album.name }} · {{ album.photoCount }}</option>
      </select></label>
      <div class="filter-row">
        <select v-model="ws.filters.format" aria-label="照片格式">
          <option value="">全部格式</option>
          <option>RAW</option>
          <option>JPEG</option>
          <option>PNG</option></select
        ><select v-model="ws.filters.minRating" aria-label="最低星级">
          <option value="">全部星级</option>
          <option v-for="i in 5" :key="i" :value="String(i)">
            {{ i }} 星以上
          </option>
        </select>
      </div>
      <select v-model="ws.filters.processingState" aria-label="图像处理状态">
        <option value="">全部处理状态</option>
        <option value="READY">可编辑</option>
        <option value="IMPORTING">导入中</option>
        <option value="PROCESSING">处理中</option>
        <option value="FAILED">处理失败</option>
        <option value="STALE">待生成预览</option>
      </select>
      <template v-if="ws.mode === 'studio'">
        <details class="library-organizer">
          <summary>专业筛选<span v-if="ws.filters.flag || ws.filters.colorLabel || ws.filters.tag"> · 已启用</span></summary>
          <div class="library-stack">
            <label class="field compact-field">旗标筛选<select v-model="ws.filters.flag" aria-label="旗标筛选"><option value="">所有旗标</option><option value="PICK">精选</option><option value="REJECT">淘汰</option><option value="NONE">无旗标</option></select></label>
            <label class="field compact-field">色标筛选<select v-model="ws.filters.colorLabel" aria-label="色标筛选"><option value="">所有色标</option><option value="RED">红色</option><option value="YELLOW">黄色</option><option value="GREEN">绿色</option><option value="BLUE">蓝色</option><option value="PURPLE">紫色</option><option value="NONE">无色标</option></select></label>
            <label class="field compact-field">标签筛选<input v-model="ws.filters.tag" maxlength="40" placeholder="精确匹配标签" /></label>
          </div>
        </details>
        <LibraryOrganizationPanel />
      </template>
      <button v-else-if="ws.filters.flag || ws.filters.colorLabel || ws.filters.tag" class="text-tool" @click="ws.filters.flag = ''; ws.filters.colorLabel = ''; ws.filters.tag = ''">清除专业筛选条件</button>
      <div class="library-sort">
        <span>{{ ws.loading ? "加载中…" : `${ws.photos.length} 张照片` }}</span
        ><select v-model="ws.filters.sort" aria-label="照片排序">
          <option value="createdAt">导入时间</option>
          <option value="name">文件名称</option>
        </select>
      </div>
    </div>
    <div class="library-grid">
      <ThumbnailCell
        v-for="photo in ws.photos"
        :key="photo.id"
        :photo="photo"
        @activate="emit('activate', photo.id, $event)"
      />
      <p v-if="!ws.photos.length" class="empty-note">
        {{ ws.loading ? "正在加载…" : "没有匹配照片" }}
      </p>
      <button
        v-if="ws.nextCursor"
        class="load-more"
        :disabled="ws.loading"
        @click="ws.loadPhotos(true)"
      >
        加载更多
      </button>
    </div>
    <button class="library-import" @click="emit('import')">
      <Icon name="Plus" />导入照片
    </button>
  </aside>
</template>
