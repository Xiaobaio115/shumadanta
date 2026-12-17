<script setup lang="ts">
import { computed } from "vue";
import { useMasks } from "../stores/masks";
import { useEditor } from "../stores/editor";
import Icon from "./Icon.vue";
const masks = useMasks(), editor = useEditor();
const layer = computed(() => masks.polygonLayer);
const active = computed(() => layer.value?.mask.kind === "POLYGON" ? layer.value.mask : null);
const polygonLayers = computed(() => masks.layers.filter(item => item.mask.kind === "POLYGON"));
function start() {
  masks.addPolygon();
}
// Presets are mutually exclusive states: each one also fixes the inverted flag,
// because "darken background" and "brighten subject" use opposite sides of the
// same polygon.
function setInverted(value: boolean) {
  masks.change(l => { if (l.mask.kind === "POLYGON") l.mask.inverted = value; });
}
function setExposure(ev: number) {
  const current = layer.value;
  if (!current) return;
  if (current.kind === "LOCAL_EXPOSURE") masks.change(l => { if (l.kind === "LOCAL_EXPOSURE") l.exposureEv = ev; });
  else masks.color("exposureEv", ev);
}
function brighten() {
  setInverted(false);
  setExposure(.7);
}
function darken() {
  setInverted(true);
  setExposure(-.6);
}
function vivid() {
  setInverted(false);
  if (layer.value?.kind === "LOCAL_EXPOSURE") masks.upgradeColor();
  masks.color("saturation", .3);
  masks.color("temperatureOffset", .06);
}
function reset() {
  setInverted(false);
  if (layer.value?.kind === "LOCAL_EXPOSURE") masks.change(l => { if (l.kind === "LOCAL_EXPOSURE") l.exposureEv = 0; });
  else {
    masks.color("exposureEv", 0);
    masks.color("saturation", 0);
    masks.color("temperatureOffset", 0);
  }
}
</script>

<template>
  <div class="easy-selection" data-testid="easy-selection">
    <template v-if="!active">
      <button class="easy-selection-start" :disabled="!editor.canEdit" @click="start">
        <Icon name="ScanFace" :size="22" />
        <span><strong>圈出要调整的地方</strong><small>随手画一圈，边缘会自动贴住物体</small></span>
      </button>
      <p class="easy-selection-note">不需要设置参数，圈完直接选一个效果。边缘吸附只跟随明显反差，不代表能识别物体。</p>
    </template>
    <template v-else>
      <button class="easy-selection-start easy-selection-again" :disabled="masks.drawingLasso" @click="start">
        <Icon name="ScanFace" :size="18" />
        <span><strong>圈选另一处</strong><small>需要调整别的地方时，再画一圈</small></span>
      </button>
      <p class="easy-selection-step">{{ masks.drawingLasso ? '正在圈选：沿着物体边缘拖一圈，松手自动完成' : '已选中 · 点一下马上看效果' }}</p>
      <div v-if="polygonLayers.length > 1" class="easy-selection-chips" aria-label="已圈选的区域">
        <span v-for="(item, index) in polygonLayers" :key="item.id" class="easy-selection-chip" :class="{ active: item.id === masks.selectedId }">
          <button type="button" @click="masks.select(item.id)">选区 {{ index + 1 }}</button>
          <button type="button" class="easy-selection-chip-remove" :aria-label="'删除选区 ' + (index + 1)" @click="masks.removeById(item.id)">×</button>
        </span>
      </div>
      <div class="easy-selection-presets">
        <button data-testid="easy-brighten" :disabled="masks.drawingLasso" @click="brighten">提亮主体</button>
        <button data-testid="easy-darken" :disabled="masks.drawingLasso" @click="darken">压暗背景</button>
        <button data-testid="easy-vivid" :disabled="masks.drawingLasso" @click="vivid">更有色彩</button>
      </div>
      <div class="easy-selection-actions">
        <button @click="masks.editPolygon()">重新圈选</button>
        <button :disabled="masks.drawingLasso" @click="reset">还原</button>
        <button @click="masks.remove()">删除选区</button>
      </div>
      <p v-if="masks.message" class="easy-selection-note" role="status">{{ masks.message }}</p>
      <p class="easy-selection-note">吸附适合高反差、轮廓清晰的物体；毛发、半透明或低反差边缘需要重新圈选或改用画笔。</p>
    </template>
  </div>
</template>
