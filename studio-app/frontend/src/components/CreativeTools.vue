<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import CreativePortraitSummary from "./CreativePortraitSummary.vue";
import DetailControls from "./DetailControls.vue";
import OverlayControls from "./OverlayControls.vue";
import EasyBackground from "./EasyBackground.vue";
import LipMakeup from "./LipMakeup.vue";
import HairMakeup from "./HairMakeup.vue";
import BrowMakeup from "./BrowMakeup.vue";
import EyeshadowMakeup from "./EyeshadowMakeup.vue";
import MaskControls from "./MaskControls.vue";
import BeautyPresets from "./BeautyPresets.vue";
import EasySelection from "./EasySelection.vue";
import EasyRepair from "./EasyRepair.vue";
import ParametricControls from "./ParametricControls.vue";
import DraftActions from "./DraftActions.vue";
import ReshapeControls from "./ReshapeControls.vue";
import { useReshape } from "../stores/reshape";
import { useFaceDetection } from "../stores/face-detection";
import { useMasks } from "../stores/masks";
import { useOverlays } from "../stores/overlays";
import ColorControls from "./ColorControls.vue";
import ColorLooksPanel from "./ColorLooksPanel.vue";
import GeometryControls from "./GeometryControls.vue";
import HistoryPanel from "./HistoryPanel.vue";
import Icon from "./Icon.vue";
const emit = defineEmits<{ "adjust-portrait": [id: string]; "tray-expanded": [value: boolean] }>();
const faces = useFaceDetection(), masks = useMasks(), reshape = useReshape(), overlays = useOverlays();
const easyBeautyManual = ref(false);
const easyMakeupManual = ref(false), easyMakeupSection = ref("lips");
const selected = ref(""),
  expanded = ref(false);
watch(expanded, value => emit("tray-expanded", value), { immediate: true, flush: "sync" });
onBeforeUnmount(() => emit("tray-expanded", false));
// Entering canvas adjustment clears the existing tray out of the photograph.
watch(() => overlays.viewRequest, () => {
  if (["text", "sticker"].includes(selected.value)) expanded.value = false;
});
const tools = [
  { id: "beauty", name: "美颜", icon: "ScanFace" },
  { id: "filter", name: "滤镜", icon: "Palette" },
  { id: "color", name: "调色", icon: "SlidersHorizontal" },
  { id: "tint", name: "妆发", icon: "Brush" },
  { id: "blur", name: "局部模糊", icon: "Circle" },
  { id: "detail", name: "细节", icon: "Focus" },
  { id: "portrait", name: "AI 写真", icon: "Sparkles" },
  { id: "background", name: "换背景", icon: "Image" },
  { id: "erase", name: "消除", icon: "Eraser" },
  { id: "sticker", name: "贴纸", icon: "Sticker" },
  { id: "text", name: "文字", icon: "Type" },
  { id: "collage", name: "拼图", icon: "LayoutGrid" },
  { id: "mask", name: "局部光线", icon: "Circle" },
  { id: "select", name: "圈选", icon: "ScanFace" },
  { id: "crop", name: "裁剪", icon: "Crop" },
  { id: "history", name: "历史", icon: "Clock" },
];
const tool = computed(() => tools.find((t) => t.id === selected.value));
const categoryRow = ref<HTMLElement>();
async function collapse() {
  expanded.value = false;
  await nextTick();
  categoryRow.value?.querySelector<HTMLButtonElement>(`[data-tool="${selected.value}"]`)?.focus();
}
function choose(id: string) {
  if (selected.value === id) expanded.value = !expanded.value;
  else {
    selected.value = id;
    expanded.value = true;
  }
}
</script>
<template>
  <section class="creative-tools" aria-label="轻松创作工具">
    <CreativePortraitSummary @adjust="emit('adjust-portrait', $event)" />
    <div
      v-if="expanded || ['mask','beauty','tint','blur','erase','text','sticker','select'].includes(selected)"
      v-show="expanded"
      class="creative-tray"
      role="region"
      :aria-label="`${tool?.name ?? '工具'}参数`"
      :class="{ 'creative-mask-editing': (masks.editing || reshape.editing || faces.reviewing) && (['mask','background','beauty','tint','blur','erase','select'].includes(selected)), 'drawing-lasso': masks.drawingLasso, 'creative-repair-tray': selected === 'erase' }"
    >
      <div class="tray-heading">
        <strong>{{ tool?.name }}</strong
        ><button
          class="icon-button"
          aria-label="收起工具参数"
          @click="collapse"
        >
          <Icon name="ChevronDown" :size="15" />
        </button>
      </div>
      <ColorLooksPanel
        v-if="selected === 'filter'"
        @close="collapse"
      /><ColorControls v-else-if="selected === 'color'" simple /><div v-else-if="selected === 'beauty'" class="portrait-tools easy-beauty"><BeautyPresets easy /><ParametricControls easy /><DraftActions v-if="!easyBeautyManual" /><details :open="easyBeautyManual" @toggle="easyBeautyManual = ($event.target as HTMLDetailsElement).open"><summary>手动液化与局部柔肤</summary><template v-if="easyBeautyManual"><ReshapeControls /><MaskControls retouch hide-beauty /></template></details></div><div v-else-if="selected === 'tint'" class="easy-makeup"><div class="makeup-tabs" role="group" aria-label="妆发类别"><button :aria-pressed="easyMakeupSection === 'lips'" @click="easyMakeupSection = 'lips'">唇色</button><button :aria-pressed="easyMakeupSection === 'brows'" @click="easyMakeupSection = 'brows'">眉色</button><button :aria-pressed="easyMakeupSection === 'eyeshadow'" @click="easyMakeupSection = 'eyeshadow'">眼影</button><button :aria-pressed="easyMakeupSection === 'hair'" @click="easyMakeupSection = 'hair'">发色</button></div><LipMakeup v-if="easyMakeupSection === 'lips'" easy /><BrowMakeup v-else-if="easyMakeupSection === 'brows'" easy /><EyeshadowMakeup v-else-if="easyMakeupSection === 'eyeshadow'" easy /><HairMakeup v-else easy /><details :open="easyMakeupManual" @toggle="easyMakeupManual = ($event.target as HTMLDetailsElement).open"><summary>手动妆发与局部编辑</summary><MaskControls v-if="easyMakeupManual" creative="LOCAL_TINT" hide-auto-makeup /></details></div><MaskControls v-else-if="selected === 'blur'" creative="LOCAL_BLUR" /><EasyRepair v-else-if="selected === 'erase'" /><DetailControls v-else-if="selected === 'detail'" easy /><OverlayControls v-else-if="selected === 'text' || selected === 'sticker'" /><MaskControls v-else-if="selected === 'mask'"
      /><EasySelection v-else-if="selected === 'select'" /><EasyBackground v-else-if="selected === 'background'" /><GeometryControls v-else-if="selected === 'crop'" /><HistoryPanel
        v-else-if="selected === 'history'"
      />
      <div v-else class="creative-unavailable">
        <Icon :name="tool?.icon ?? 'CircleHelp'" :size="24" />
        <p>{{ tool?.name }}尚未接入。可以先使用调色与裁剪完成基础调整。</p>
      </div>
    </div>
    <div ref="categoryRow" class="creative-category-row" data-workspace-region="tools" tabindex="-1" role="group" aria-label="轻松创作工具类别">
      <button
        v-for="item in tools"
        :key="item.id"
        :data-tool="item.id"
        :class="{ active: selected === item.id && expanded }"
        :aria-expanded="selected === item.id && expanded"
        @click="choose(item.id)"
      >
        <Icon :name="item.icon" :size="21" /><span>{{ item.name }}</span>
      </button>
    </div>
  </section>
</template>


<style scoped>
.makeup-tabs { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; margin-bottom: 12px; border-bottom: 1px solid var(--border); }
.makeup-tabs button { border: 0; border-bottom: 2px solid transparent; border-radius: 0; min-width: 0; padding: 8px 4px; background: transparent; color: var(--muted); }
.makeup-tabs button[aria-pressed="true"] { color: var(--accent); border-bottom-color: var(--accent); }
</style>
