<script setup lang="ts">
import { useEditor } from "../stores/editor";
const editor = useEditor();
</script>
<template>
  <div class="mask-actions draft-actions" aria-label="草稿操作历史">
    <button aria-label="撤销草稿操作" :disabled="!editor.canUndoDraft" @click="editor.undoDraft">撤销草稿操作</button>
    <button aria-label="重做草稿操作" :disabled="!editor.canRedoDraft" @click="editor.redoDraft">重做草稿操作</button>
  </div>
</template>
