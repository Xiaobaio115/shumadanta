<script setup lang="ts">
import Modal from "./Modal.vue";
defineProps<{ studio: boolean }>();
const emit = defineEmits<{ close: [] }>();
</script>
<template>
  <Modal title="键盘操作" @close="emit('close')">
    <div class="dialog-body keyboard-help">
      <p>按 Tab 移动焦点，Shift + Tab 返回上一项。页面开头提供画布、工具、图库和胶片栏的快捷跳转。</p>
      <dl>
        <dt>画布缩放</dt><dd>焦点在画布时，+ / − 缩放，0 适应窗口。</dd>
        <dt>画布平移</dt><dd>没有正在编辑的选区或构图时，方向键移动 40 像素；Shift + 方向键移动 120 像素。</dd>
        <dt>原图对比</dt><dd>焦点在“按住原图”时，按住空格或 Enter 查看，松开恢复。</dd>
        <dt>左右分割</dt><dd>方向键移动分割线；Page Up / Page Down 快速移动；Home / End 移到两端。</dd>
        <dt>选片</dt><dd>焦点在缩略图时使用方向键、Home / End；Shift 扩展连续选择。</dd>
        <dt>草稿与保存</dt><dd>Ctrl / ⌘ + Z 撤销，Ctrl / ⌘ + Shift + Z 重做，Ctrl / ⌘ + S 保存版本。输入文字或弹窗中保留控件自己的操作。</dd>
      </dl>
      <details v-if="studio"><summary>专业工作室操作</summary><p>焦点在侧栏分隔线上时，左右方向键调整宽度，Home / End 使用最小或最大宽度。选区与取样点的方向键继续由当前工具处理。</p><p>智能套索完成后，按 Tab 聚焦内外轮廓顶点或整体移动手柄；方向键微调 1 个显示画布像素，Shift + 方向键微调 10 像素。无效轮廓会提示并保留原选区，调整可撤销。</p></details>
      <details v-else><summary>轻松创作操作</summary><p>在底部选择工具，再进入参数区域。收起参数后，焦点回到刚才的工具。专业编辑的已有细节仍保留在共享草稿中。</p></details>
      <p class="muted">查看方式与区域跳转不会改动草稿。参数调整会改草稿，“保存版本”才新增正式历史。</p>
    </div>
  </Modal>
</template>
