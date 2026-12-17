<script setup lang="ts">
import { computed, ref } from "vue";
import ColorPresetFiles from "./ColorPresetFiles.vue";
import { useEditor } from "../stores/editor";
import { useWorkspace } from "../stores/workspace";
import { defaultAdvancedColor, channels, bands, zones, parseCube } from "../domain/advanced-color";
import type { AdvancedColor, CurveChannel, HslBand, GradingZone } from "../api/types";
const editor=useEditor(),ws=useWorkspace();
const channel=ref<CurveChannel>("master"),band=ref<HslBand>("red"),zone=ref<GradingZone>("shadows");
const error=ref(""),importing=ref(false);
const value=computed(()=>editor.active?.draft.advancedColor??defaultAdvancedColor());
const ready=computed(()=>ws.capabilities?.tools.some(t=>t.toolId==="ADVANCED_COLOR"&&t.availability==="READY")??false);
const disabled=computed(()=>!editor.canEdit||!ready.value||importing.value);
const points=computed(()=>value.value.curves[channel.value].map((v,i)=>(i*25)+","+(100-v*100)).join(" "));
const hslFields=[{key:"hue",label:"色相"},{key:"saturation",label:"饱和度"},{key:"lightness",label:"明度"}] as const;
const gradeFields=[{key:"hue",label:"染色色相",min:0,max:360,step:1},{key:"saturation",label:"染色强度",min:0,max:1,step:.01},{key:"luminance",label:"分级亮度",min:-.25,max:.25,step:.005}] as const;
function change(fn:(p:AdvancedColor)=>void) { if(disabled.value)return; editor.update(r=>{ r.advancedColor??=defaultAdvancedColor();fn(r.advancedColor); }); }
function number(event:Event,fn:(v:number)=>void) {const n=(event.target as HTMLInputElement).valueAsNumber;if(Number.isFinite(n))fn(n);}
async function importLut(event:Event) {
  const input=event.target as HTMLInputElement,file=input.files?.[0];input.value="";if(!file||disabled.value)return;
  const document=editor.active,draft=document?.draft;importing.value=true;error.value="";
  try { if(file.size>1024*1024)throw new Error("LUT文件不能超过1 MiB。");const lut=parseCube(await file.text(),file.name);
    if(editor.active!==document||editor.active?.draft!==draft)throw new Error("照片或草稿已变化，未应用此LUT，请重新导入。");
    if(!editor.canEdit||!ready.value)throw new Error("当前照片不可编辑，未应用此LUT。");
    editor.update(r=>{r.advancedColor??=defaultAdvancedColor();r.advancedColor.lut=lut;});
  }catch(e){error.value=e instanceof Error?e.message:"无法读取LUT。";}finally{importing.value=false;}
}
</script>
<template>
  <section class="advanced-color" aria-label="专业调色" data-testid="advanced-color">
    <div class="advanced-heading"><h3>专业调色</h3><button :disabled="!editor.canEdit||!editor.active?.draft.advancedColor" @click="editor.update(r=>{delete r.advancedColor})">全部重置</button></div>
    <p v-if="!ready" role="status">处理服务尚未支持专业调色，已有参数会保留。</p>
    <p v-else class="advanced-help">调整即时进入草稿。按原尺寸处理，完成后更新预览。</p>
    <fieldset :disabled="disabled"><label class="advanced-toggle"><input type="checkbox" :checked="value.enabled" aria-label="启用专业调色" @change="change(p=>{p.enabled=!p.enabled})" />启用专业调色</label></fieldset>
    <fieldset :disabled="disabled||!value.enabled">
      <details open><summary>曲线</summary><div class="advanced-body">
        <label>通道<select v-model="channel" aria-label="曲线通道"><option v-for="c in channels" :key="c.key" :value="c.key">{{c.label}}</option></select></label>
        <svg viewBox="-4 -4 108 108" class="curve-chart" role="img" :aria-label="'当前'+channels.find(c=>c.key===channel)?.label"><path d="M0 0V100H100V0Z M25 0V100 M50 0V100 M75 0V100 M0 25H100 M0 50H100 M0 75H100" class="curve-grid"/><path d="M0 100L100 0" class="curve-diagonal"/><polyline :points="points" class="curve-line"/><circle v-for="(v,i) in value.curves[channel]" :key="i" :cx="i*25" :cy="100-v*100" r="1.8" /></svg>
        <label v-for="(v,i) in value.curves[channel]" :key="i" class="advanced-row"><span>输入 {{i*25}}%</span><input type="range" min="0" max="1" step=".01" :aria-label="'曲线节点'+i" :value="v" @input="number($event,n=>change(p=>{p.curves[channel][i]=n}))"/><output>{{Math.round(v*100)}}%</output></label>
        <button @click="change(p=>{p.curves[channel]=[0,.25,.5,.75,1]})">重置当前通道</button>
      </div></details>
      <details><summary>HSL · 分色调整</summary><div class="advanced-body">
        <div class="hsl-bands" role="group" aria-label="HSL色带"><button v-for="b in bands" :key="b.key" :aria-pressed="band===b.key" :aria-label="b.label+'色色带'" :title="b.label" @click="band=b.key"><i :style="{background:b.color}"/><span>{{b.label}}</span></button></div>
        <label v-for="f in hslFields" :key="f.key" class="advanced-row"><span>{{f.label}}</span><input type="range" min="-1" max="1" step=".01" :aria-label="'HSL'+f.label" :value="value.hsl[band][f.key]" @input="number($event,n=>change(p=>{p.hsl[band][f.key]=n}))"/><output>{{Math.round(value.hsl[band][f.key]*100)}}</output></label>
        <button @click="change(p=>{p.hsl[band]={hue:0,saturation:0,lightness:0}})">重置当前色带</button>
      </div></details>
      <details><summary>色彩分级</summary><div class="advanced-body">
        <label>明暗区域<select v-model="zone" aria-label="分级区域"><option v-for="z in zones" :key="z.key" :value="z.key">{{z.label}}</option></select></label>
        <label v-for="f in gradeFields" :key="f.key" class="advanced-row"><span>{{f.label}}</span><input type="range" :min="f.min" :max="f.max" :step="f.step" :aria-label="f.label" :value="value.grading[zone][f.key]" @input="number($event,n=>change(p=>{p.grading[zone][f.key]=n}))"/><output>{{value.grading[zone][f.key].toFixed(f.key==='hue'?0:2)}}</output></label>
        <button @click="change(p=>{p.grading[zone]={hue:0,saturation:0,luminance:0}})">重置当前区域</button>
      </div></details>
      <details><summary>LUT · 本地色彩映射</summary><div class="advanced-body">
        <label class="lut-import">导入 .cube<input type="file" accept=".cube" aria-label="导入LUT" @change="importLut"/></label><p class="advanced-help">支持2–17阶、0–1输入域的3D LUT；数据随版本保存。</p>
        <template v-if="value.lut"><p class="lut-name">{{value.lut.title}} · {{value.lut.size}}³</p><label class="advanced-row"><span>强度</span><input type="range" aria-label="LUT强度" min="0" max="1" step=".01" :value="value.lut.amount" @input="number($event,n=>change(p=>{if(p.lut)p.lut.amount=n}))"/><output>{{Math.round(value.lut.amount*100)}}%</output></label><button @click="change(p=>{p.lut=null})">移除LUT</button></template>
      </div></details>
      <details><summary>暗角与颗粒</summary><div class="advanced-body">
        <label class="advanced-row"><span>暗角</span><input type="range" aria-label="暗角" min="-1" max="1" step=".01" :value="value.vignette" @input="number($event,n=>change(p=>{p.vignette=n}))"/><output>{{Math.round(value.vignette*100)}}</output></label><p class="advanced-help">负值压暗边缘，正值提亮边缘。</p>
        <label class="advanced-row"><span>颗粒</span><input type="range" aria-label="颗粒" min="0" max="1" step=".01" :value="value.grain" @input="number($event,n=>change(p=>{p.grain=n}))"/><output>{{Math.round(value.grain*100)}}</output></label>
        <label>颗粒种子<input type="number" aria-label="颗粒种子" min="0" max="2147483647" step="1" :value="value.grainSeed" @change="number($event,n=>change(p=>{p.grainSeed=n}))"/></label><p class="advanced-help">相同种子与原图像素位置可重复呈现相同颗粒。</p>
        <button @click="change(p=>{p.vignette=0;p.grain=0;p.grainSeed=0})">重置暗角与颗粒</button>
      </div></details>
    </fieldset>
    <ColorPresetFiles />
    <p v-if="error" role="alert">{{error}}</p>
  </section>
</template>
<style scoped>
.advanced-color{border-top:1px solid var(--border);margin-top:14px;padding-top:14px;display:grid;gap:10px;font-size:12px}.advanced-heading{display:flex;align-items:center;justify-content:space-between}h3{font-size:13px;margin:0}.advanced-help{color:var(--muted);font-size:11px;line-height:1.6;margin:0}fieldset{margin:0;padding:0;border:0;min-width:0}details{border-bottom:1px solid var(--border)}summary{cursor:pointer;padding:12px 0;font-weight:600}.advanced-body{display:grid;gap:12px;padding-bottom:14px}label{display:flex;align-items:center;justify-content:space-between;gap:8px}.advanced-toggle{justify-content:flex-start}.advanced-row{display:grid;grid-template-columns:62px minmax(0,1fr) 36px;gap:8px}output{font-variant-numeric:tabular-nums;text-align:right;font-size:11px}input[type=range]{width:100%;min-width:0;accent-color:var(--accent)}input[type=number]{width:110px}select,input[type=number]{background:var(--surface);color:inherit;border:1px solid var(--border);padding:5px;border-radius:4px;max-width:100%}button{background:transparent;border:1px solid var(--border);border-radius:4px;color:inherit;padding:6px 8px;font-size:11px}button:disabled,fieldset:disabled{opacity:.5}.curve-chart{width:min(100%,240px);justify-self:center;background:var(--surface);aspect-ratio:1}.curve-grid{stroke:var(--border);fill:none;stroke-width:.4}.curve-diagonal{stroke:var(--muted);stroke-width:.4;stroke-dasharray:2;fill:none}.curve-line{stroke:var(--accent);stroke-width:1;fill:none}circle{fill:var(--accent)}.hsl-bands{display:grid;grid-template-columns:repeat(4,1fr);gap:5px}.hsl-bands button{display:flex;align-items:center;gap:5px;padding:6px 4px;justify-content:center}.hsl-bands i{width:9px;height:9px;border-radius:50%;display:block}.hsl-bands button[aria-pressed=true]{border-color:var(--accent)}.lut-import{display:grid;gap:8px}input[type=file]{max-width:100%;font-size:11px}.lut-name{overflow-wrap:anywhere;margin:0}p[role=alert]{color:var(--danger,#d46b5f);line-height:1.5}
</style>
