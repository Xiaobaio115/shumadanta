<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useEditor } from "../stores/editor";
import { useParametricGeometry } from "../stores/parametric-geometry";
import { useFaceDetection } from "../stores/face-detection";
import { FEATURE_INFO } from "../domain/parametric-geometry";
import type { ReshapeFeature } from "../api/types";
const props=defineProps<{easy?:boolean}>();
const editor=useEditor(),shape=useParametricGeometry(),faces=useFaceDetection();
const bodyFeature=ref<ReshapeFeature>("WAIST"),candidateId=ref("");
const candidates=computed(()=>faces.detection?.faces.filter(f=>f.mesh?.length===478)??[]);
watch(candidates,list=>{if(!list.some(f=>f.id===candidateId.value))candidateId.value=list[0]?.id??"";},{immediate:true});
const groups=computed(()=>shape.personGroups.map(g=>g.id));
const groupLabel=(id:string)=>shape.personGroups.find(g=>g.id===id)?.label??"待确认人物";
const group=computed(()=>groups.value.includes(shape.selected?.groupId??"")?shape.selected!.groupId:groups.value[0]);
const currentPerson=computed(()=>shape.personGroups.find(g=>g.id===(props.easy?group.value:shape.selected?.groupId)));
const visible=computed(()=>shape.targets.filter(t=>props.easy?t.groupId===group.value&&["FACE_WIDTH","EYE_WIDTH"].includes(t.feature):t.id===shape.selectedId));
function selectGroup(event:Event){const id=(event.target as HTMLSelectElement).value;const first=shape.targets.find(t=>t.groupId===id);if(first)shape.select(first.id);}
const percent=(v:number)=>+(v*100).toFixed(2);
function changeAmount(id:string,event:Event){
  const input=event.target as HTMLInputElement;
  shape.amount(id,input.valueAsNumber/100);
  input.value=String(percent(shape.targets.find(t=>t.id===id)?.amount??0));
}
function changeEnabled(event:Event){
  const input=event.target as HTMLInputElement;
  if(shape.selected)shape.commit({...shape.selected,enabled:input.checked});
  input.checked=shape.selected?.enabled??false;
}
onBeforeUnmount(shape.finish);
</script>
<template>
  <section class="parametric-controls" :aria-label="easy?'自然微调':'五官与身体参数'">
    <h3>{{ easy?'自然微调':'五官与身体参数' }}</h3>
    <button :disabled="!editor.canEdit||!shape.available||!faces.fineAvailable||shape.busy" @click="shape.detect()">{{ shape.busy?'正在定位人脸…':'定位五官' }}</button>
    <div v-if="candidates.length>1" class="candidate-controls"><label>定位人物<select v-model="candidateId" aria-label="选择定位人物"><option v-for="f in candidates" :key="f.id" :value="f.id">人物 {{ (faces.detection?.faces.findIndex(face=>face.id===f.id)??-1)+1 }}</option></select></label><button :disabled="!editor.canEdit||!shape.available||shape.busy" @click="shape.detect(candidateId)">添加此人物参数</button></div>
    <p v-if="!shape.available" role="status" class="mask-hint">参数调整引擎暂不可用，请检查本机处理服务。</p>
    <p class="mask-hint">默认不改变外貌。负值减小，正值增大；下巴正值延长。</p>
    <fieldset :disabled="!editor.canEdit||!shape.available||shape.busy">
      <label v-if="easy&&groups.length>1">选择人物<select aria-label="选择微调人物" :value="group" @change="selectGroup"><option v-for="g in groups" :key="g" :value="g">{{ groupLabel(g) }}</option></select></label>
      <template v-if="!easy">
        <label>手动身体部位<select v-model="bodyFeature" aria-label="身体调整部位"><option value="SHOULDERS">肩宽</option><option value="WAIST">腰宽</option><option value="HIPS">胯宽</option><option value="LIMB">四肢宽度</option></select></label>
        <button :disabled="shape.targets.length>=32" @click="shape.addBody(bodyFeature)">添加手动身体目标</button>
        <label v-if="shape.targets.length">调整目标<select :value="shape.selectedId" aria-label="选择参数目标" @change="shape.select(($event.target as HTMLSelectElement).value)"><option v-for="(t,i) in shape.targets" :key="t.id" :value="t.id">{{ FEATURE_INFO[t.feature].mesh.length === 0 ? '手动身体' : groupLabel(t.groupId) }} · {{ FEATURE_INFO[t.feature].label }}</option></select></label>
      </template>
      <p v-if="currentPerson" class="mask-hint" data-testid="parametric-person-context" role="status">当前：{{ currentPerson.label }}<template v-if="!currentPerson.confirmed"> · 待重新定位。{{ easy?'已有参数保留，请到专业工作室确认目标。':'原有参数保持，可归零、停用或移除；继续调整请移除旧目标后重新定位。' }}</template></p>
      <label v-for="t in visible" :key="t.id" class="parametric-range">
        <span>{{ FEATURE_INFO[t.feature].label }}</span><output>{{ percent(t.amount) }}%</output>
        <input type="range" :aria-label="FEATURE_INFO[t.feature].label+'强度'" min="-100" max="100" step="1" :value="percent(t.amount)" @input="changeAmount(t.id,$event)" />
        <input v-if="!easy" type="number" :aria-label="FEATURE_INFO[t.feature].label+'数值'" min="-100" max="100" step="1" :value="percent(t.amount)" @input="changeAmount(t.id,$event)" />
      </label>
      <div v-if="!easy&&shape.selected" class="parametric-actions">
        <button :aria-pressed="shape.editing" @click="shape.editing?shape.finish():shape.start()">{{ shape.editing?'查看调整结果':'校准画布锚点' }}</button><button @click="shape.reset">当前参数归零</button>
        <label><input type="checkbox" aria-label="启用参数目标" :checked="shape.selected.enabled" @change="changeEnabled" />启用此目标</label><button @click="shape.remove">移除当前目标</button>
      </div>
    </fieldset>
    <p v-if="!easy" class="mask-hint">锚点固定在完整原图上，可拖动或用方向键校准。自动五官锚点限于当前人物，强度为0时也会检查归属；身体部位需手动对齐。照片使用局部二维变形，复杂侧脸和遮挡请逐一检查。</p>
    <p v-else class="mask-hint">更多五官、身体参数和锚点校准可在专业工作室中调整。</p>
    <p v-if="shape.error" role="alert">{{ shape.error }}</p><p v-if="shape.message" role="status" class="mask-hint">{{ shape.message }}</p>
  </section>
</template>
<style scoped>
.parametric-controls{border-bottom:1px solid var(--border);padding-bottom:16px;margin-bottom:16px}.parametric-controls fieldset{border:0;padding:0;margin:12px 0;display:grid;gap:12px;min-width:0}.parametric-controls label{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.parametric-controls select{width:100%;min-width:0}.parametric-range span{flex:1}.parametric-range input[type=range]{width:100%}.parametric-range input[type=number]{width:72px;margin-left:auto}.parametric-actions{display:flex;flex-wrap:wrap;gap:8px}.parametric-controls h3{margin-bottom:10px}
</style>
