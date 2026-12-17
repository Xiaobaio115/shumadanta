<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from "vue";
import type { GeometryTarget } from "../api/types";
const props=defineProps<{target:GeometryTarget;size:{width:number;height:number};panning?:boolean;revision?:string}>();
const emit=defineEmits<{anchor:[index:number,point:[number,number]]}>();
const svg=ref<SVGSVGElement>(),pending=ref<{index:number;point:[number,number];pointer:number}|null>(null);
const points=computed(()=>props.target.anchors.map((p,i)=>i===pending.value?.index?pending.value.point:p));
const width=computed(()=>Math.max(1,props.size.width-1)),height=computed(()=>Math.max(1,props.size.height-1));
const radius=computed(()=>Math.min(width.value,height.value)*.017);
function cancel(){pending.value=null;}
watch(()=>[props.target,props.size.width,props.size.height,props.panning,props.revision],cancel,{flush:"sync"});
onMounted(()=>window.addEventListener("blur",cancel));
onBeforeUnmount(()=>window.removeEventListener("blur",cancel));
function position(e:PointerEvent):[number,number]{const r=svg.value!.getBoundingClientRect();return [Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))];}
function down(e:PointerEvent,i:number){if(e.button!==0||props.panning)return;e.preventDefault();e.stopPropagation();(e.target as SVGElement).focus();pending.value={index:i,point:[...props.target.anchors[i]!] as [number,number],pointer:e.pointerId};svg.value!.setPointerCapture(e.pointerId);}
function move(e:PointerEvent){if(pending.value?.pointer===e.pointerId){e.stopPropagation();pending.value={...pending.value,point:position(e)};}}
function up(e:PointerEvent){if(pending.value?.pointer!==e.pointerId)return;e.stopPropagation();const i=pending.value.index,p=position(e);pending.value=null;if(svg.value?.hasPointerCapture(e.pointerId))svg.value.releasePointerCapture(e.pointerId);emit("anchor",i,p);}
function key(e:KeyboardEvent,i:number){if(e.key==="Escape"){pending.value=null;e.stopPropagation();return;}const d:Record<string,[number,number]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};if(!d[e.key])return;e.preventDefault();e.stopPropagation();const p=props.target.anchors[i]!,step=e.shiftKey?10:1;emit("anchor",i,[Math.max(0,Math.min(1,p[0]+d[e.key]![0]*step/width.value)),Math.max(0,Math.min(1,p[1]+d[e.key]![1]*step/height.value))]);}
</script>
<template>
  <svg ref="svg" class="parametric-overlay" data-testid="parametric-overlay" aria-label="参数目标锚点" :viewBox="'0 0 '+width+' '+height" preserveAspectRatio="none" @pointermove="move" @pointerup="up" @pointercancel="pending=null" @lostpointercapture="pending=null">
    <template v-for="(_,i) in points" :key="i"><line v-if="i%2===0" :x1="points[i]![0]*width" :y1="points[i]![1]*height" :x2="points[i+1]![0]*width" :y2="points[i+1]![1]*height" /></template>
    <g v-for="(p,i) in points" :key="i"><circle tabindex="0" role="button" :aria-label="'调整锚点 '+(i+1)" :data-anchor-index="i" :cx="p[0]*width" :cy="p[1]*height" :r="radius" @pointerdown="down($event,i)" @keydown="key($event,i)" /><text :x="p[0]*width" :y="p[1]*height" :font-size="radius*1.2">{{ i+1 }}</text></g>
  </svg>
</template>
<style scoped>
.parametric-overlay{position:absolute;inset:0;width:100%;height:100%;overflow:visible;touch-action:none;pointer-events:none}.parametric-overlay line{stroke:#f0bd6e;stroke-width:2;vector-effect:non-scaling-stroke;stroke-dasharray:6 4}.parametric-overlay circle{fill:#30271d;stroke:#f0bd6e;stroke-width:2;vector-effect:non-scaling-stroke;cursor:move;pointer-events:auto}.parametric-overlay circle:focus{stroke:white;stroke-width:3;outline:none}.parametric-overlay text{fill:white;text-anchor:middle;dominant-baseline:central;pointer-events:none}
</style>
