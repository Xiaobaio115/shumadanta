<script setup lang="ts">
import { ref } from "vue";
import { useWorkspace } from "../stores/workspace";
import { useTasks, stateLabel } from "../stores/tasks";
import { useEditor } from "../stores/editor";
import { useAssistant } from "../stores/assistant";
import { assistantPlans, type AssistantPlanId } from "../domain/assistant";
import DraftActions from "./DraftActions.vue";
import Icon from "./Icon.vue";
const emit = defineEmits<{ tasks: [] }>();
const ws = useWorkspace(), tasks = useTasks(), editor = useEditor(), assistant = useAssistant();
const plan = ref<AssistantPlanId>("NATURAL_BRIGHT");
const stepStatus = () => assistant.candidate?.state === "applied" ? "已写入草稿" : assistant.candidate?.state === "ready" || assistant.candidate?.state === "applying" ? "候选已预览" : assistant.candidate?.state === "stale" ? "已失效" : assistant.candidate?.state === "failed" ? "预览失败" : "等待候选预览";
</script>
<template><section class="assistant-panel" aria-label="本地规则助手">
  <span class="assistant-symbol"><Icon name="WandSparkles" :size="26" /></span><h2>本地规则助手</h2>
  <p>使用固定规则组合真实编辑步骤，不是大模型，也不理解自由文本。</p>
  <label>选择方案<select v-model="plan" aria-label="助手方案" data-testid="assistant-plan" :disabled="!editor.canEdit"><option v-for="item in assistantPlans" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
  <p class="muted">{{ assistantPlans.find(p => p.id === plan)?.description }}</p>
  <button class="full-width" data-testid="assistant-generate" :disabled="!editor.canEdit || assistant.candidate?.state === 'applying'" @click="assistant.generate(plan)">{{ assistant.generating ? '重新生成方案' : '生成候选方案' }}</button>
  <template v-if="assistant.candidate"><h3>{{ assistant.candidate.name }} · 候选方案</h3>
    <ol class="assistant-steps"><li v-for="step in assistant.candidate.steps" :key="step.key" data-testid="assistant-step"><strong>{{ step.label }} → {{ step.value }}</strong><span>{{ stepStatus() }}</span></li></ol>
    <img v-if="assistant.candidate.previewUrl" class="assistant-candidate-image" data-testid="assistant-preview" :src="assistant.candidate.previewUrl" alt="本地规则方案候选效果" />
    <p role="status" data-testid="assistant-status">{{ assistant.candidate.message }}</p>
    <p v-if="assistant.candidate.state === 'stale'" role="alert" data-testid="assistant-conflict">旧方案已失效，请重新生成；若正式版本改变，请先重新加载照片。</p>
    <button class="full-width primary" data-testid="assistant-apply" :disabled="!assistant.canApply" @click="assistant.apply">确认方案并写入草稿</button><DraftActions />
  </template><p v-if="assistant.error" role="alert">{{ assistant.error }}</p>
  <div class="engine-status"><i :class="{ online: ws.engineState === 'online' }"></i>{{ ws.engineLabel }}</div>
  <h3>执行中的任务 · {{ tasks.active.length }}</h3><p v-for="job in tasks.active.slice(0, 4)" :key="job.id" class="muted">{{ ws.photoCache[job.photoId]?.displayName ?? '照片' }} · {{ stateLabel[job.state] }}</p>
  <button class="full-width" @click="emit('tasks')"><Icon name="Clock" />查看任务中心</button>
</section></template>
