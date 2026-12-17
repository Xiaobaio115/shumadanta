<script setup lang="ts">
import { nextTick, ref } from "vue";
import DetailControls from "./DetailControls.vue";
import OverlayControls from "./OverlayControls.vue";
import BackgroundControls from "./BackgroundControls.vue";
import MaskControls from "./MaskControls.vue";
import ParametricControls from "./ParametricControls.vue";
import PortraitDetails from "./PortraitDetails.vue";
import ReshapeControls from "./ReshapeControls.vue";
import ColorControls from "./ColorControls.vue";
import AdvancedColorControls from "./AdvancedColorControls.vue";
import ColorLooksPanel from "./ColorLooksPanel.vue";
import GeometryControls from "./GeometryControls.vue";
import HistoryPanel from "./HistoryPanel.vue";
import AssistantPanel from "./AssistantPanel.vue";
import Icon from "./Icon.vue";
import { useEditor } from "../stores/editor";
const props = defineProps<{ assistant: boolean }>();
const emit = defineEmits<{
  "update:assistant": [value: boolean];
  tasks: [];
  close: [];
}>();
const editor = useEditor(),
  expanded = ref("color"),
  looksExpanded = ref(false);
const panelElement = ref<HTMLElement>();
const autoLocatePortrait = ref(true);
function toggleGroup(id: string) {
  autoLocatePortrait.value = true;
  expanded.value = expanded.value === id ? "" : id;
}
async function openPortraitDetails() {
  autoLocatePortrait.value = false;
  expanded.value = "portrait";
  await nextTick();
  const control = panelElement.value?.querySelector<HTMLSelectElement>('[data-testid="portrait-detail-layer"]');
  control?.scrollIntoView({ block: "nearest", inline: "nearest" });
  control?.focus({ preventScroll: true });
}
defineExpose({ openPortraitDetails });
const groups = [
  { id: "color", name: "调色", icon: "SlidersHorizontal" },
  {
    id: "portrait",
    name: "人像精修",
    icon: "ScanFace",

  },
  {
    id: "ai",
    name: "AI 工具",
    icon: "Sparkles",
    tools: "AI 追色 · 一键美化 · 补光 · 换背景 · 祛路人 · 消除 · 扩图 · 超清",
  },
  {
    id: "mask",
    name: "蒙版与图层",
    icon: "Copy",
  },
  { id: "creative", name: "手动妆发与修补", icon: "Brush" },
  { id: "detail", name: "细节增强", icon: "Focus" },
  { id: "overlays", name: "文字与贴纸", icon: "Type" },
  { id: "background", name: "手动背景", icon: "Image" },
  { id: "history", name: "编辑历史", icon: "Clock" },
];
</script>
<template>
  <aside ref="panelElement" class="inspector-panel" data-workspace-region="tools" tabindex="-1" aria-label="编辑面板">
    <div class="inspector-tabs">
      <button
        :class="{ active: !props.assistant }"
        :aria-pressed="!props.assistant"
        @click="emit('update:assistant', false)"
      >
        编辑</button
      ><button
        :class="{ active: props.assistant }"
        :aria-pressed="props.assistant"
        @click="emit('update:assistant', true)"
      >
        <Icon name="WandSparkles" :size="14" />AI 助手</button
      ><button
        class="icon-button dock-close"
        aria-label="收起编辑面板"
        @click="emit('close')"
      >
        <Icon name="PanelRight" :size="15" />
      </button>
    </div>
    <div class="inspector-scroll">
      <AssistantPanel v-if="props.assistant" @tasks="emit('tasks')" /><template
        v-else
        ><section class="inspector-context">
          <span class="eyebrow">DEVELOP</span>
          <h2>光影与色彩</h2>
          <span>{{
            editor.active ? "基础调整 · 曲线 · HSL · 色彩分级" : "选择一张照片开始编辑"
          }}</span>
        </section>
        <section v-for="group in groups" :key="group.id" class="tool-group">
          <button
            class="accordion-heading"
            :aria-expanded="expanded === group.id"
            @click="toggleGroup(group.id)"
          >
            <Icon :name="group.icon" :size="16" /><strong>{{
              group.name
            }}</strong
            ><span
              v-if="group.tools"
              class="unavailable-dot"
              title="尚未接入处理引擎"
            ></span
            ><Icon
              :name="expanded === group.id ? 'ChevronDown' : 'ChevronRight'"
              :size="14"
            />
          </button>
          <div v-if="expanded === group.id" class="accordion-body">
            <template v-if="group.id === 'color'"
              ><div class="looks-disclosure">
                <button
                  class="looks-disclosure-button"
                  :aria-expanded="looksExpanded"
                  @click="looksExpanded = !looksExpanded"
                >
                  <Icon name="Palette" :size="15" /><strong
                    >调色建议与滤镜</strong
                  ><Icon
                    :name="looksExpanded ? 'ChevronDown' : 'ChevronRight'"
                    :size="14"
                  />
                </button>
                <ColorLooksPanel
                  v-if="looksExpanded"
                  @close="looksExpanded = false"
                />
              </div>
              <ColorControls />
              <AdvancedColorControls /></template
            ><div v-else-if="group.id === 'portrait'" class="portrait-tools"><PortraitDetails /><ParametricControls /><ReshapeControls /><MaskControls retouch :auto-locate="autoLocatePortrait" /></div><MaskControls v-else-if="group.id === 'creative'" creative="LOCAL_TINT" /><DetailControls v-else-if="group.id === 'detail'" /><OverlayControls v-else-if="group.id === 'overlays'" /><MaskControls v-else-if="group.id === 'mask'" /><BackgroundControls v-else-if="group.id === 'background'" @edit-mask="expanded = 'mask'" /><HistoryPanel
              v-else-if="group.id === 'history'"
            />
            <div v-else class="unavailable-tools">
              <p>{{ group.tools }}</p>
              <span>尚未接入处理引擎，当前不可用。</span>
            </div>
          </div>
        </section>
        <section class="framing-section">
          <h3><Icon name="Crop" :size="15" />构图</h3>
          <GeometryControls /></section
      ></template>
    </div>
    <div class="inspector-footer">
      <Icon name="CheckCheck" :size="14" />{{
        editor.active?.dirty
          ? "草稿保留在本机 · 请显式保存"
          : "非破坏性编辑 · 原始文件保留"
      }}
    </div>
  </aside>
</template>
