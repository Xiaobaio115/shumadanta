<script setup lang="ts">
import { useRoute, useRouter } from "vue-router";
import { useWorkspace } from "../stores/workspace";
import { useUi } from "../stores/ui";
import Icon from "./Icon.vue";
import { isNativeDesktop } from "../platform/native";
defineProps<{ home?: boolean; exportDisabled?: boolean }>();
const emit = defineEmits<{ assistant: []; export: []; tasks: []; culling: [] }>();
const native = isNativeDesktop();
function requestOpen() {
  window.dispatchEvent(new Event("studio:open-files"));
}
const ws = useWorkspace(),
  route = useRoute(),
  router = useRouter(),
  ui = useUi();
function navigate(mode: "creative" | "studio") {
  ws.setMode(mode);
  void router.push({
    name: mode,
    params: ws.projectId ? { projectId: ws.projectId } : {},
    query: ws.photoId ? { photoId: ws.photoId } : {},
  });
}
</script>
<template>
  <header class="app-header">
    <RouterLink to="/" class="brand" aria-label="数码蛋挞首页"
      ><span class="brand-icon"><Icon name="Aperture" :size="23" /></span
      ><span>数码蛋挞<small>PHOTO STUDIO</small></span></RouterLink
    >
    <nav class="mode-nav" aria-label="工作模式">
      <button
        :class="{ active: route.name === 'creative' }"
        :aria-current="route.name === 'creative' ? 'page' : undefined"
        @click="navigate('creative')"
      >
        <Icon name="Sparkles" />轻松创作</button
      ><button
        :class="{ active: route.name === 'studio' }"
        :aria-current="route.name === 'studio' ? 'page' : undefined"
        @click="navigate('studio')"
      >
        <Icon name="SlidersHorizontal" />专业工作室
      </button>
    </nav>
    <div class="header-actions">
      <button
        v-if="native"
        class="quiet open-files-trigger"
        aria-label="打开照片"
        title="打开照片（Ctrl+O）"
        @click="requestOpen"
      >
        <Icon name="FolderOpen" /><span>打开照片</span>
      </button>
      <button v-if="!home" class="quiet culling-trigger" aria-label="辅助选片" :disabled="!ws.projectId" @click="emit('culling')">
        <Icon name="CheckCheck" /><span>辅助选片</span>
      </button>
      <button
        class="quiet assistant-trigger"
        aria-label="AI 助手"
        @click="emit('assistant')"
      >
        <Icon name="WandSparkles" /><span>AI 助手</span></button
      ><button
        class="icon-button secondary-nav"
        aria-label="云空间：尚未启用"
        title="云空间尚未启用"
        @click="ui.notice = '云空间尚未启用，照片与编辑版本保存在本机。'"
      >
        <Icon name="Cloud" /></button
      ><button
        class="icon-button secondary-nav"
        aria-label="用户中心：本机模式"
        title="本机模式，无账号登录"
        @click="ui.notice = '当前为本机模式，尚未接入账号服务。'"
      >
        <Icon name="UserRound" /></button
      ><button
        v-if="!home"
        class="primary export-button"
        :disabled="exportDisabled"
        @click="emit('export')"
      >
        <Icon name="Download" /><span>导出</span></button
      ><button
        v-else
        class="icon-button"
        aria-label="任务中心"
        @click="emit('tasks')"
      >
        <Icon name="Clock" />
      </button>
    </div>
  </header>
</template>

<style scoped>
@media (max-width: 899px) { .culling-trigger span, .open-files-trigger span { display: none; } }
</style>
