<script setup lang="ts">
import { ref, watch } from "vue";
import type { Photo } from "../api/types";
import { artifactUrl } from "../api/client";
import { useWorkspace } from "../stores/workspace";
import { stateLabel } from "../stores/tasks";
import Icon from "./Icon.vue";
const props = defineProps<{ photo: Photo; compact?: boolean }>();
const emit = defineEmits<{ activate: [event: MouseEvent | KeyboardEvent] }>();
const ws = useWorkspace(),
  broken = ref(false);
watch(
  () => props.photo.thumbnailArtifactId,
  () => {
    broken.value = false;
  },
);
</script>
<template>
  <div
    class="thumbnail-cell"
    :class="{
      current: ws.photoId === photo.id,
      selected: ws.selection.includes(photo.id),
      compact,
    }"
  >
    <button
      class="thumbnail-image"
      :data-photo-id="photo.id"
      :aria-label="`打开 ${photo.displayName}`"
      :aria-pressed="ws.photoId === photo.id"
      @click="emit('activate', $event)"
      @keydown.enter.prevent="emit('activate', $event)"
      @keydown.space.prevent="!$event.repeat && emit('activate', $event)"
    >
      <img
        v-if="photo.thumbnailArtifactId && !broken"
        :src="artifactUrl(photo.thumbnailArtifactId)"
        :alt="photo.displayName"
        draggable="false"
        @error="broken = true"
      /><span v-else class="thumbnail-pending"
        ><Icon
          :name="
            photo.processingState === 'FAILED' || broken
              ? 'CircleAlert'
              : 'Image'
          "
        /><small>{{
          broken
            ? "缩略图缺失"
            : (stateLabel[photo.processingState] ?? "待解码")
        }}</small></span
      ><span v-if="photo.isRaw" class="format-badge">RAW</span
      ><span v-if="ws.selection.includes(photo.id)" class="selection-check"
        ><Icon name="Check" :size="11"
      /></span>
    </button>
    <div v-if="ws.mode === 'studio'" class="photo-organization-badges">
      <span v-if="photo.organization.flag && photo.organization.flag !== 'NONE'" :class="{'rejected': photo.organization.flag === 'REJECT'}">{{ photo.organization.flag === 'PICK' ? '精选' : '淘汰' }}</span>
      <span v-if="photo.organization.colorLabel && photo.organization.colorLabel !== 'NONE'" class="photo-color-label" :data-color="photo.organization.colorLabel" :aria-label="`色标：${{RED:'红色',YELLOW:'黄色',GREEN:'绿色',BLUE:'蓝色',PURPLE:'紫色'}[photo.organization.colorLabel]}`" role="img"></span>
      <span v-if="photo.organization.tags?.length" class="photo-tags" :title="photo.organization.tags.join('、')">{{ photo.organization.tags.join(' · ') }}</span>
    </div>
    <div class="thumbnail-caption">
      <span :title="photo.displayName">{{ photo.displayName }}</span
      ><button
        class="tiny-icon"
        :disabled="ws.organizationBusy"
        :class="{ favored: photo.organization.favorite }"
        :aria-label="`${photo.organization.favorite ? '取消收藏' : '收藏'} ${photo.displayName}`"
        :aria-pressed="photo.organization.favorite"
        @click.stop="
          ws.organize(photo, { favorite: !photo.organization.favorite })
        "
      >
        <Icon name="Heart" :size="12" />
      </button>
    </div>
    <div class="rating-row" :aria-label="`${photo.displayName} 星级`">
      <button
        v-for="rating in 5"
        :disabled="ws.organizationBusy"
        :key="rating"
        :class="{ rated: photo.organization.rating >= rating }"
        :aria-label="`${photo.displayName} ${rating}星，重复点击清除`"
        @click.stop="
          ws.organize(photo, {
            rating: photo.organization.rating === rating ? 0 : rating,
          })
        "
      >
        <Icon name="Star" :size="10" />
      </button>
    </div>
  </div>
</template>
