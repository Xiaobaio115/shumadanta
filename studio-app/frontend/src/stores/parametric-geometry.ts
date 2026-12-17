import { computed, ref, shallowReactive, watch } from "vue";
import { defineStore } from "pinia";
import { useEditor } from "./editor";
import { useUi } from "./ui";
import { useWorkspace } from "./workspace";
import { useMasks } from "./masks";
import { useReshape } from "./reshape";
import { useOverlays } from "./overlays";
import { useFaceDetection } from "./face-detection";
import { automaticFaceGuardError, faceAnchorOwnershipError, bodyTarget, faceTargets, targetsError, FEATURE_INFO } from "../domain/parametric-geometry";
import type { GeometryTarget, ReshapeFeature } from "../api/types";
export const useParametricGeometry=defineStore("parametric-geometry",()=>{
  const editor=useEditor(),ws=useWorkspace(),masks=useMasks(),reshape=useReshape(),faces=useFaceDetection(),overlays=useOverlays();
  // Session-only provenance: restored/calibrated targets cannot be silently rebound
  // to face-N from a different detection. Zero/disable/remove remain available.
  const provenance=shallowReactive(new Map<string,{prepared:NonNullable<Awaited<ReturnType<typeof faces.prepareFineDetection>>>;snapshot:string;doc:typeof editor.active;groupId:string;feature:ReshapeFeature}>());
  const editing=ref(false),selectedId=ref(""),busy=ref(false),message=ref(""),error=ref("");
  const targets=computed(()=>editor.active?.draft.geometry.targets??[]);
  const selected=computed(()=>targets.value.find(t=>t.id===selectedId.value));
  // Display identity must come from the same live detection as the edit guard.
  // Subsets/insertion order and opaque historical group IDs do not identify people.
  const personGroups=computed(()=>{
    const detection=faces.detection,doc=editor.active;
    const snapshot=detection?JSON.stringify(detection):"";
    const groups=[...new Set(targets.value.filter(t=>FEATURE_INFO[t.feature].mesh.length>0).map(t=>t.groupId))];
    return groups.map((id,index)=>{
      const ordinal=detection?.faces.findIndex(face=>"face-shape-"+face.id===id)??-1;
      const confirmed=ordinal>=0&&targets.value.filter(t=>t.groupId===id).every(t=>{
        const proof=provenance.get(t.id);
        return !!proof&&proof.doc===doc&&proof.groupId===id&&proof.feature===t.feature&&
          proof.snapshot===snapshot&&proof.prepared.isCurrent();
      });
      return {id,confirmed,label:confirmed?"人物 "+(ordinal+1):"待确认分组 "+(index+1)};
    });
  });
  const available=computed(()=>ws.capabilities?.tools.some(t=>t.toolId==="PARAMETRIC_RESHAPE"&&t.availability==="READY")??false);
  watch(()=>[ws.photoId,ws.mode,editor.active?.basisId],()=>{editing.value=false;error.value="";message.value="";},{flush:"sync"});
  watch(()=>[masks.editing,reshape.editing,overlays.editing,faces.reviewing,editor.active?.cropEditing,editor.canEdit],()=>{
    if(masks.editing||reshape.editing||overlays.editing||faces.reviewing||editor.active?.cropEditing||!editor.canEdit)editing.value=false;
  },{flush:"sync"});
  watch(()=>targets.value.map(t=>t.id),()=>{if(!selected.value)selectedId.value=targets.value[0]?.id??"";},{flush:"sync",immediate:true});
  function finish(){editing.value=false;}
  function select(id:string){if(targets.value.some(t=>t.id===id))selectedId.value=id;}
  function start(id=selectedId.value){
    if(!editor.canEdit||!editor.active?.originalUrl||ws.mode!=="studio"||!available.value)return;
    select(id);if(!selected.value)return;
    masks.editing=false;reshape.finish();overlays.finish();faces.finishReview();editor.active.cropEditing=false;editing.value=true;
  }
  function commit(target:GeometryTarget){
    if(!editor.canEdit||!available.value||busy.value)return false;
    const next=targets.value.map(t=>t.id===target.id?target:t);if(!next.some(t=>t.id===target.id))return false;
    const problem=targetsError(next);if(problem){error.value=problem;return false;}
    const previous=targets.value.find(t=>t.id===target.id)!;
    // Group IDs are opaque recipe data; the feature determines whether ownership is required.
    const facial=FEATURE_INFO[previous.feature].mesh.length>0||FEATURE_INFO[target.feature].mesh.length>0;
    const relocated=previous.groupId!==target.groupId||previous.feature!==target.feature||JSON.stringify(previous.anchors)!==JSON.stringify(target.anchors);
    let authorization;
    if(facial&&(relocated||(target.enabled&&target.amount!==0))){
      const proof=provenance.get(target.id),doc=editor.active!;
      const bound = (t: GeometryTarget) => {
        const other = provenance.get(t.id);
        return other && other.doc === doc && other.groupId === t.groupId && other.feature === t.feature &&
          other.prepared.jobId === proof?.prepared.jobId && other.snapshot === proof?.snapshot &&
          other.prepared.isCurrent() && JSON.stringify(other.prepared.detection) === other.snapshot;
      };
      if(!proof || !bound(target) || next.some(t=>t.enabled && t.amount!==0 && FEATURE_INFO[t.feature].mesh.length>0 && !bound(t))){
        error.value="无法确认目标与当前人物定位的对应关系，草稿未变。可归零、停用或移除旧目标；需要继续自动调整时，请移除旧目标后重新定位五官。";message.value="";return false;
      }
      const source={sourceSha256:doc.draft.source?.originalSha256??"",width:doc.photo.width??0,height:doc.photo.height??0};
      const problem=(target.enabled&&target.amount!==0?automaticFaceGuardError(next,doc.draft.geometry.manualControlPoints,proof.prepared.detection,source):"")||
        faceAnchorOwnershipError(target,proof.prepared.detection,source);
      if(problem){error.value=problem;message.value="";return false;}
      if(target.enabled && target.amount!==0) authorization=proof.prepared;
    }
    const ok=editor.update(r=>{r.geometry.targets=next;}, authorization);
    if(ok){error.value="";message.value="参数已进入草稿，可撤销。";}
    else {error.value=useUi().error;message.value="";}
    return ok;
  }
  function amount(id:string,value:number){const t=targets.value.find(t=>t.id===id);return !!t&&commit({...t,amount:value});}
  function anchor(index:number,p:[number,number]){
    if(!editing.value||ws.mode!=="studio"||!selected.value)return false;
    const t={...selected.value,anchors:selected.value.anchors.map(a=>[...a] as [number,number])};
    if(index<0||index>=t.anchors.length)return false;t.anchors[index]=p;return commit(t);
  }
  function reset(){if(!selected.value)return;commit({...selected.value,amount:0});}
  function remove(){
    if(!selected.value||!editor.canEdit||busy.value)return;
    const id=selectedId.value;
    if(editor.update(r=>{r.geometry.targets=r.geometry.targets.filter(t=>t.id!==id);})){editing.value=false;error.value="";message.value="已移除当前目标，可撤销。";}
  }
  function addBody(feature:ReshapeFeature){
    if(!editor.canEdit||!available.value||busy.value)return;
    if(!["SHOULDERS","WAIST","HIPS","LIMB"].includes(feature))return;
    const target=bodyTarget(feature),problem=targetsError([...targets.value,target]);
    if(problem){error.value=problem;return;}
    if(editor.update(r=>{r.geometry.targets.push(target);})){selectedId.value=target.id;start();message.value="这是手动身体目标，请先拖动两端锚点对齐部位；当前强度为0。";}
  }
  async function detect(faceId=""){
    if(!editor.canEdit||!available.value||!faces.fineAvailable||busy.value)return false;
    const doc=editor.active!,draft=doc.draft;busy.value=true;error.value="";message.value="";
    try{
      const prepared=await faces.prepareFineDetection();
      if(!prepared?.jobId?.trim()||!prepared.isCurrent()||editor.active!==doc||doc.draft!==draft){if(editor.active===doc)error.value=faces.error||"定位期间状态已变化，未覆盖草稿。";return false;}
      // A new target instance must not replace an older undoable instance's detection proof.
      // Person/feature deduplication stays stable; only the instance ID is fresh.
      const additions=prepared.detection.faces.filter(face=>!faceId||face.id===faceId).flatMap(faceTargets)
        .filter(t=>!targets.value.some(e=>e.groupId===t.groupId&&e.feature===t.feature))
        .map(t=>({...t,id:"face-target-"+crypto.randomUUID()}));
      if(!additions.length){message.value=targets.value.length?"现有人脸目标已保留；没有新增可靠目标。":"没有可用的精细人脸锚点，请使用手动液化。";return false;}
      const problem=targetsError([...targets.value,...additions]);if(problem){error.value=problem+" 可在定位人物中选择一人添加，或移除不需要的目标。";return false;}
      if(!prepared.isCurrent()||doc.draft!==draft||!editor.update(r=>{r.geometry.targets.push(...additions);}))return false;
      for(const t of additions)provenance.set(t.id,{prepared,snapshot:JSON.stringify(prepared.detection),doc,groupId:t.groupId,feature:t.feature});
      faces.finishReview();masks.editing=false;reshape.finish();selectedId.value=additions[0]!.id;
      message.value="已定位 "+new Set(additions.map(t=>t.groupId)).size+" 张人脸；所有新参数为0，调整后才改变照片。非零自动调整会检查其他已检出人物的脸部范围；不覆盖身体遮挡或漏检人物。";
      if(prepared.detection.skippedFaces||prepared.detection.truncated)message.value+=" 部分人脸未取得可靠定位，请检查。";
      return true;
    }catch(e){if(editor.active===doc)error.value=e instanceof Error?e.message:"定位失败";return false;}
    finally{busy.value=false;}
  }
  return {editing,selectedId,selected,busy,message,error,targets,personGroups,available,select,start,finish,commit,amount,anchor,reset,remove,addBody,detect};
});
