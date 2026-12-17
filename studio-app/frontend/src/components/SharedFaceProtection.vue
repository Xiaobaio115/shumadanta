<script setup lang="ts">
import { computed } from "vue";
import { useEditor } from "../stores/editor";
import { useFaceDetection } from "../stores/face-detection";
import { useMasks } from "../stores/masks";
const editor = useEditor(), masks = useMasks(), faces = useFaceDetection();
const available = computed(() => faces.sharedProtectionAvailable);
const config = computed(() => masks.selected?.kind === "LOCAL_RETOUCH" ? masks.selected.params.sharedProtection : undefined);
function toggle() {
  if (!editor.canEdit || (!available.value && !config.value?.enabled)) return;
  masks.change(layer => {
    if (layer.kind !== "LOCAL_RETOUCH") return;
    if (layer.params.sharedProtection?.enabled) delete layer.params.sharedProtection;
    else layer.params.sharedProtection = { version: 1, enabled: true };
  });
}
</script>
<template>
  <section class="shared-face-protection" aria-label="多人五官保护">
    <label><input type="checkbox" aria-label="同时保护其他人脸五官" :checked="config?.enabled ?? false" :disabled="!editor.canEdit || (!available && !config?.enabled)" @change="toggle" />同时保护其他人脸五官</label>
    <p class="mask-hint">柔肤时避开其他已启用柔肤选区的眼眉和嘴唇。保护随选区移动；禁用、删除、反选或强度为零的其他选区不参与保护。</p>
    <template v-if="available && faces.protectedFaces.length > 1 && faces.protectedFaces.some(layer => layer.id === masks.selectedId)">
      <p class="mask-hint" role="status">{{ faces.unsharedFaces.length ? `还有 ${faces.unsharedFaces.length} 个有效人脸层未避开其他人的五官。` : `已开启 ${faces.protectedFaces.length} 个有效人脸层的相互保护。` }}</p>
      <button v-if="faces.unsharedFaces.length" type="button" :disabled="!editor.canEdit" @click="faces.protectAllFaces">为全部有效人脸层开启相互保护</button>
    </template>
    <p v-else-if="available && config?.enabled && faces.protectedFaces.length === 1 && faces.protectedFaces[0]?.id === masks.selectedId" class="mask-hint" role="status">目前只修一人。再添加人脸时，此层会自动避开对方的五官。</p>
    <p v-else-if="!config?.enabled && available" class="mask-hint">当前使用单层保护。打开开关可为此层增加多人保护。</p>
    <p v-if="!available" role="status" class="mask-hint">请更新本地处理服务以启用多人保护。</p>
  </section>
</template>
<style scoped>
.shared-face-protection { display: grid; gap: 8px; padding-block: 12px; border-block: 1px solid var(--border); }
label { display: flex; gap: 8px; align-items: center; font-size: 12px; }
</style>
