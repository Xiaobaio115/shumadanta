<script setup lang="ts">
import { useEditor } from "../stores/editor";
import DraftActions from "./DraftActions.vue";
import Icon from "./Icon.vue";
const editor = useEditor();
</script>
<template>
  <div class="history-panel">
    <DraftActions />
    <div class="history-actions">
      <button
        :disabled="
          !editor.active ||
          editor.active.busy ||
          editor.active.conflict ||
          !!editor.active.recovery ||
          (!editor.active.dirty &&
            !editor.active.history.find((r) => r.id === editor.active?.basisId)
              ?.parentId)
        "
        @click="editor.undo"
      >
        <Icon name="Undo2" />撤销</button
      ><button
        :disabled="
          !editor.active ||
          editor.active.busy ||
          editor.active.conflict ||
          !!editor.active.recovery ||
          !editor.active.history.some(
            (r) => r.parentId === editor.active?.basisId,
          )
        "
        @click="editor.redo"
      >
        <Icon name="Redo2" />重做
      </button>
    </div>
    <p v-if="editor.active?.dirty" class="draft-history">
      <i></i>未保存的调色与构图
    </p>
    <div v-if="editor.active" class="history-tree">
      <button
        v-for="revision in [...editor.active.history].reverse()"
        :key="revision.id"
        :class="{ current: revision.id === editor.active.basisId }"
        :disabled="
          editor.active.busy ||
          editor.active.conflict ||
          !!editor.active.recovery
        "
        @click="editor.move(revision.id)"
      >
        <Icon
          :name="revision.id === editor.active.basisId ? 'Check' : 'Clock'"
          :size="14"
        /><span
          ><strong
            >版本 {{ revision.seq }} ·
            {{ revision.seq === 0 ? "原始照片" : revision.label }}</strong
          ><small
            >{{
              revision.parentId
                ? `来自版本 ${editor.active.history.find((r) => r.id === revision.parentId)?.seq ?? "—"}`
                : "导入基线"
            }}
            ·
            {{
              new Date(revision.createdAt).toLocaleTimeString("zh-CN", {
                hour: "2-digit",
                minute: "2-digit",
              })
            }}</small
          ></span
        >
      </button>
    </div>
    <p v-else class="empty-note">选择照片查看历史。</p>
    <p class="muted">切换版本保留全部分支。星标与收藏不计入图像历史。</p>
  </div>
</template>
