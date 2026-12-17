<script setup lang="ts">
import { useId, onMounted, onBeforeUnmount, ref, watch } from "vue";
import Icon from "./Icon.vue";
import { focusableControls } from "../domain/focus-navigation";
const props = defineProps<{ title: string; wide?: boolean; locked?: boolean }>();
const headingId = useId();
const emit = defineEmits<{ close: [] }>();
const element = ref<HTMLDialogElement>(),
  previous = document.activeElement as HTMLElement | null;
let backdropPointer: number | undefined;
let backdropClick: number | undefined;
function resetBackdrop() {
  backdropPointer = undefined;
  backdropClick = undefined;
}
function outsideDialog(event: MouseEvent) {
  const dialog = element.value;
  if (!dialog || event.target !== dialog) return false;
  const bounds = dialog.getBoundingClientRect();
  return event.clientX < bounds.left || event.clientX > bounds.right ||
    event.clientY < bounds.top || event.clientY > bounds.bottom;
}
function startBackdrop(event: PointerEvent) {
  resetBackdrop();
  if (!props.locked && event.isPrimary && event.button === 0 && outsideDialog(event))
    backdropPointer = event.pointerId;
}
function endBackdrop(event: PointerEvent) {
  const started = backdropPointer;
  resetBackdrop();
  if (!props.locked && event.isPrimary && event.button === 0 &&
      started === event.pointerId && outsideDialog(event)) backdropClick = event.pointerId;
}
function dismissBackdrop(event: MouseEvent) {
  const completed = backdropClick;
  resetBackdrop();
  // Padding and a drag ending outside share the dialog click target with its backdrop.
  // Require a complete primary-pointer gesture outside the dialog before dismissing.
  if (!props.locked && completed !== undefined && event.detail > 0 &&
      (!("pointerId" in event) || event.pointerId === completed) && outsideDialog(event)) emit("close");
}
watch(() => props.locked, resetBackdrop, { flush: "sync" });
function containTab(event: KeyboardEvent) {
  if (event.key !== "Tab" || !element.value) return;
  const controls = focusableControls(element.value);
  const first = controls[0], last = controls.at(-1);
  if (!first || !last) { event.preventDefault(); element.value.focus(); return; }
  if (event.shiftKey && (document.activeElement === first || document.activeElement === element.value)) {
    event.preventDefault(); last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === element.value)) {
    event.preventDefault(); first.focus();
  }
}
onMounted(() => {
  element.value?.showModal();
  window.addEventListener("blur", resetBackdrop);
});
onBeforeUnmount(() => {
  window.removeEventListener("blur", resetBackdrop);
  resetBackdrop();
  element.value?.close();
  if (previous?.isConnected && !previous.closest("[inert]")) previous.focus();
});
</script>
<template>
  <dialog
    ref="element"
    class="dialog"
    :class="{ wide }"
    :aria-labelledby="headingId"
    tabindex="-1"
    @keydown="containTab"
    @cancel.prevent="!locked && emit('close')"
    @pointerdown="startBackdrop"
    @pointerup="endBackdrop"
    @pointercancel="resetBackdrop"
    @click="dismissBackdrop"
  >
    <header class="dialog-heading">
      <h2 :id="headingId">{{ title }}</h2>
      <button
        class="icon-button"
        aria-label="关闭对话框"
        :disabled="locked"
        @click="emit('close')"
      >
        <Icon name="X" />
      </button>
    </header>
    <slot />
  </dialog>
</template>
