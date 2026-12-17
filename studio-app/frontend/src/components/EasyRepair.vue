<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from "vue";
import { useEditor } from "../stores/editor";
import { useMasks } from "../stores/masks";
import { useEasyRepair } from "../stores/easy-repair";
import { repairSourceWasClamped } from "../domain/easy-repair";
import DraftActions from "./DraftActions.vue";
const editor = useEditor(), masks = useMasks(), repair = useEasyRepair();
const outside = computed(() => !!repair.selected && repairSourceWasClamped(repair.selected));
const otherRepairs = computed(() => masks.layers.filter(layer => layer.kind === "LOCAL_HEAL").length - repair.layers.length);
onMounted(repair.enter);
onBeforeUnmount(repair.leave);
</script>
<template>
  <section class="easy-repair" data-testid="easy-repair" aria-label="点状消除">
    <p class="repair-intro">从附近干净位置取样，修补小斑点。周边融合参考选区外的色调，减少深色斑点残影；取样处的杂物仍会带入，请避开。</p>
    <div class="repair-heading">
      <button class="primary" data-testid="repair-new" :disabled="!repair.canAdd" @click="repair.start">新建点状修补</button>
      <small>{{ masks.layers.length }} / 8 处局部调整</small>
    </div>
    <p v-if="masks.layers.length >= 8" class="repair-note" role="status">局部调整已满，请删除不需要的区域后再添加。</p>
    <label v-if="repair.layers.length" class="repair-choice">当前修补
      <select aria-label="当前点状修补" :value="repair.selected?.id ?? ''" :disabled="!editor.canEdit" @change="repair.select(($event.target as HTMLSelectElement).value)">
        <option v-if="!repair.selected" value="" disabled>选择一处修补</option>
        <option v-for="(layer, index) in repair.layers" :key="layer.id" :value="layer.id">修补 {{ index + 1 }}{{ layer.enabled ? '' : '（已停用）' }}</option>
      </select>
    </label>
    <template v-if="repair.selected">
      <label class="repair-choice">修补方式
        <select aria-label="修补方式" data-testid="repair-method" :value="repair.selected.params.method ?? 'CLONE'" :disabled="!editor.canEdit" @change="repair.method(($event.target as HTMLSelectElement).value)">
          <option value="BOUNDARY_V2">周边融合</option>
          <option value="TEXTURE_V2">纹理融合</option>
          <option v-if="repair.selected.params.method === 'BOUNDARY_V1'" value="BOUNDARY_V1">周边融合（旧版）</option>
          <option v-if="repair.selected.params.method === 'TEXTURE_V1'" value="TEXTURE_V1">纹理融合（旧版）</option>
          <option value="CLONE">原样仿制</option>
        </select>
      </label>
      <p class="repair-step" data-testid="repair-step">{{ masks.editing ? (masks.tool === 'draw' ? '① 拖出小椭圆，框住瑕疵' : masks.sampling ? '② 点击干净纹理，确定取样点' : '拖动椭圆或取样点微调，再查看结果') : '查看结果；需要时可继续修改这处修补' }}</p>
      <div class="repair-actions">
        <button data-testid="repair-draw" :disabled="!editor.canEdit" @click="repair.draw">重画修补范围</button>
        <button data-testid="repair-sample" :aria-pressed="masks.editing && masks.sampling" :disabled="!editor.canEdit" @click="repair.sample">选择干净取样点</button>
        <button data-testid="repair-result" :disabled="!editor.canEdit || !repair.hasSource" @click="repair.view">查看修补结果</button>
      </div>
      <label class="repair-strength">强度 <output>{{ Math.round(repair.selected.params.amount * 100) }}%</output>
        <input type="range" aria-label="修补强度" min="0" max="100" step="1" :disabled="!editor.canEdit" :value="repair.selected.params.amount * 100" @input="repair.amount(Number(($event.target as HTMLInputElement).value) / 100)" />
      </label>
      <p v-if="!repair.hasSource" class="repair-note">尚未选择不同的取样位置，当前不会产生修补效果。</p>
      <p v-if="outside" class="repair-note" role="status">原配方的取样范围超出照片，请重新取样；打开面板不会改动原配方。</p>
      <p v-if="!repair.selected.enabled" class="repair-note">这处修补已停用，可在专业模式的蒙版面板重新启用。</p>
      <button class="repair-remove" data-testid="repair-remove" :disabled="!editor.canEdit" @click="repair.remove">删除当前修补</button>
    </template>
    <p v-if="otherRepairs" class="repair-note">另有 {{ otherRepairs }} 处画笔、渐变或反选修补，可在专业模式继续编辑。</p>
    <p v-if="masks.message" class="repair-note" role="status">{{ masks.message }}</p>
    <DraftActions />
    <small class="repair-note">修改自动进入草稿；选择“保存版本”后可恢复历史。拖动时按 Esc 取消。</small>
  </section>
</template>
<style scoped>
.easy-repair { display: grid; gap: 12px; color: var(--text); }
.repair-intro, .repair-note, .repair-step { margin: 0; font-size: 12px; line-height: 1.6; }
.repair-intro, .repair-note { color: var(--muted); }
.repair-heading { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.repair-heading small { color: var(--muted); white-space: nowrap; font-size: 11px; }
.repair-heading button, .repair-actions button { min-height: 34px; }
.repair-choice { display: flex; justify-content: space-between; gap: 12px; align-items: center; font-size: 12px; }
.repair-choice select { min-width: 0; max-width: 68%; }
.repair-step { font-weight: 600; }
.repair-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.repair-actions button { flex: 1 1 130px; padding: 7px 9px; font-size: 12px; }
.repair-actions button[aria-pressed=true] { border-color: var(--accent); color: var(--accent); }
.repair-strength { display: grid; grid-template-columns: 1fr auto; gap: 8px; font-size: 12px; }
.repair-strength input { grid-column: 1 / -1; width: 100%; margin: 0; accent-color: var(--accent); }
.repair-remove { justify-self: start; background: transparent; font-size: 12px; }
</style>
