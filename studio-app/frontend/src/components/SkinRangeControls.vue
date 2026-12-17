<script setup lang="ts">
import { computed, ref } from "vue";
import { api } from "../api/client";
import { useEditor } from "../stores/editor";
import { useMasks } from "../stores/masks";
import { useWorkspace } from "../stores/workspace";
import { defaultSkinRange } from "../domain/skin-range";
const masks = useMasks(), editor = useEditor(), ws = useWorkspace(), refreshing = ref(false), error = ref("");
const range = computed(() => masks.selected?.kind === "LOCAL_RETOUCH" ? masks.selected.params.skinRange : undefined);
const available = computed(() => ws.capabilities?.tools.some(t => t.toolId === "SKIN_RANGE" && t.availability === "READY") ?? false);
const fields = [{ key: "sampleX", label: "取样点 X", min: 0, max: 100 }, { key: "sampleY", label: "取样点 Y", min: 0, max: 100 }, { key: "tolerance", label: "色度容差", min: 1, max: 30 }, { key: "softness", label: "范围过渡", min: 5, max: 100 }] as const;
function toggle(event: Event) {
  const enabled = (event.target as HTMLInputElement).checked;
  if (enabled && !available.value) return;
  masks.change(l => { if (l.kind === "LOCAL_RETOUCH") l.params.skinRange = { ...(l.params.skinRange ?? defaultSkinRange(l.mask)), enabled }; });
  masks.sampling = false;
}
function set(key: typeof fields[number]["key"], event: Event) {
  masks.change(l => { if (l.kind === "LOCAL_RETOUCH" && l.params.skinRange) l.params.skinRange[key] = (event.target as HTMLInputElement).valueAsNumber / 100; });
}
function pick() { masks.locate(); masks.sampling = true; masks.message = "点击面颊皮肤取样；拖动取样点可调整，Esc 取消本次移动。"; }
function remove() { masks.sampling = false; masks.change(l => { if (l.kind === "LOCAL_RETOUCH") delete l.params.skinRange; }); }
async function refresh() { refreshing.value = true; error.value = ""; try { ws.capabilities = await api.capabilities(); } catch(e) { error.value = e instanceof Error ? e.message : "能力检查失败"; } finally { refreshing.value = false; } }
</script>
<template>
  <section class="skin-range-controls" aria-label="肤色取样约束">
    <h3>肤色取样约束</h3>
    <label class="skin-range-toggle"><input type="checkbox" aria-label="启用肤色取样约束" :checked="range?.enabled ?? false" :disabled="!editor.canEdit || (!available && !range?.enabled)" @change="toggle" />按取样色度限制柔肤</label>
    <p class="mask-hint">手动取样，减少不同颜色区域受到柔肤影响。相近颜色的头发或背景仍需用蒙版避开。</p>
    <div v-if="!available" role="status"><p class="mask-hint">本机处理服务暂不支持肤色取样。</p><button :disabled="refreshing" @click="refresh">重新检查取样能力</button></div>
    <template v-if="range">
      <div class="mask-actions"><button :disabled="!editor.canEdit || !range.enabled || !available" :aria-pressed="masks.sampling" @click="pick">在照片上取样</button><button :disabled="!editor.canEdit" @click="remove">移除取样约束</button></div>
      <fieldset :disabled="!editor.canEdit || !range.enabled || !available">
        <template v-for="field in fields" :key="field.key">
          <label class="mask-field"><span>{{ field.label }} <small>%</small></span><input type="number" :aria-label="field.label + '数值'" :min="field.min" :max="field.max" step="0.1" :value="+(range[field.key]*100).toFixed(3)" @input="set(field.key,$event)" /></label>
          <input v-if="field.key === 'tolerance' || field.key === 'softness'" type="range" :aria-label="field.label" :min="field.min" :max="field.max" step="0.1" :value="range[field.key]*100" @input="set(field.key,$event)" />
        </template>
      </fieldset>
      <p class="mask-hint">容差越小，作用颜色越接近取样。圆点表示取样位置，橙色蒙版表示外层范围；实际柔肤取二者交集。透明区域取样不会产生效果。</p>
    </template>
    <p v-if="error" role="alert" class="mask-hint">{{ error }}</p>
  </section>
</template>
<style scoped>
.skin-range-controls { display: grid; gap: 9px; padding-block: 12px; border-block: 1px solid var(--border); }
.skin-range-toggle { display: flex; gap: 8px; align-items: center; font-size: 12px; }
fieldset { display: grid; gap: 8px; margin: 0; padding: 0; border: 0; min-width: 0; }
fieldset:disabled { opacity: .6; }
</style>
