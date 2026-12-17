<script setup lang="ts">
import { useUi } from "../stores/ui";
import Icon from "./Icon.vue";
defineProps<{ docked?: boolean }>();
const ui = useUi();
</script>
<template>
    <div v-if="ui.error || ui.notice" class="notifications" :class="{ docked }">
      <div v-if="ui.error" class="notification error" role="alert">
        <Icon name="CircleAlert" /><span>{{ ui.error }}</span
        ><button
          class="icon-button"
          aria-label="关闭错误提示"
          @click="ui.error = ''"
        >
          <Icon name="X" />
        </button>
      </div>
      <div v-if="ui.notice" class="notification" role="status" aria-atomic="true">
        <Icon name="Check" /><span>{{ ui.notice }}</span
        ><button
          class="icon-button"
          aria-label="关闭通知"
          @click="ui.notice = ''"
        >
          <Icon name="X" />
        </button>
      </div>
    </div>
</template>
