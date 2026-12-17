<script setup lang="ts">
import {ref} from "vue";
import {useEditor} from "../stores/editor";
import {useWorkspace} from "../stores/workspace";
import {colorPreset,parseColorPreset,applyColorPreset} from "../domain/color-preset";
const editor=useEditor(),error=ref(""),busy=ref(false);
function save() {
  if(!editor.canEdit||!editor.active)return;error.value="";
  try {const data=colorPreset(editor.active.draft,"我的调色预设"),url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="数码蛋挞-调色预设.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){error.value=e instanceof Error?e.message:"无法保存预设。";}
}
async function load(event:Event) {
  const input=event.target as HTMLInputElement,file=input.files?.[0];input.value="";if(!file||!editor.canEdit)return;
  const doc=editor.active,draft=doc?.draft;busy.value=true;error.value="";
  try {if(file.size>1024*1024)throw new Error("调色预设不能超过1 MiB。");const preset=parseColorPreset(await file.text());
    if(editor.active!==doc||editor.active?.draft!==draft||!editor.canEdit)throw new Error("照片或草稿已变化，未应用预设，请重新导入。");
    if(preset.advancedColor&&!useWorkspace().capabilities?.tools.some(t=>t.toolId==="ADVANCED_COLOR"&&t.availability==="READY"))throw new Error("处理服务尚未支持专业调色，未应用此预设。");
    editor.update(r=>applyColorPreset(r,preset));
  }catch(e){error.value=e instanceof Error?e.message:"无法读取预设。";}finally{busy.value=false;}
}
</script>
<template><details class="preset-files"><summary>我的调色预设</summary><fieldset :disabled="!editor.canEdit||busy"><button @click="save">保存调色预设文件</button><label>载入调色预设<input aria-label="载入调色预设" type="file" accept=".json,application/json" @change="load"/></label></fieldset><p>保存基础调色、曲线、HSL、分级、LUT、暗角和颗粒。载入后即时预览，可撤销。</p><p v-if="error" role="alert">{{error}}</p></details></template>
<style scoped>
.preset-files{border-top:1px solid var(--border);padding-top:12px;font-size:12px}summary{cursor:pointer;font-weight:600}fieldset{border:0;padding:12px 0 0;margin:0;display:grid;gap:12px;min-width:0}label{display:grid;gap:8px}input{max-width:100%;font-size:11px}button{background:transparent;color:inherit;border:1px solid var(--border);border-radius:4px;padding:8px}p{color:var(--muted);font-size:11px;line-height:1.65}p[role=alert]{color:var(--danger,#d46b5f)}
</style>
