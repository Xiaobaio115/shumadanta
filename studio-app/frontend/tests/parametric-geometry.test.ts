import { ref } from "vue";
import { afterEach,beforeEach,describe,it,expect,vi } from "vitest";
import { createPinia,setActivePinia,disposePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { bodyTarget,faceTargets,targetsError,FEATURE_INFO } from "../src/domain/parametric-geometry";
import { defaultRecipe,clone,recipeHash } from "../src/domain/recipe";
import { recipeEditError } from "../src/domain/reshape";
import { useParametricGeometry } from "../src/stores/parametric-geometry";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useFaceDetection } from "../src/stores/face-detection";
import { useMasks } from "../src/stores/masks";
import { useReshape } from "../src/stores/reshape";
import { useOverlays } from "../src/stores/overlays";
import { api } from "../src/api/client";
import type { FaceCandidate,FaceDetection,Job,GeometryTarget } from "../src/api/types";
import { FACE_MODEL_SHA256,faceDetectionError } from "../src/domain/face-detection";
import { LANDMARK_MODEL_SHA256 } from "../src/domain/face-landmarks";
import { detection,photoFixture } from "./face-detection.fixture";
const target=():GeometryTarget=>({...bodyTarget("WAIST"),id:"waist",groupId:"body"});
function face(id="face-1"):FaceCandidate {
  const index=Number(id.slice(5))-1,x=.1+(index%2)*.55,y=.1+Math.floor(index/2)*.27;
  return {id,x,y,width:.14,height:.16,confidence:.99-index*.01,
    landmarks:[[x+.03,y+.04],[x+.10,y+.04],[x+.065,y+.08],[x+.04,y+.12],[x+.09,y+.12]],
    mesh:Array.from({length:478},(_,i)=>[x+.02+(i%20)*.005,y+.02+Math.floor(i/20)*.005])};
}
function fineDetection(faces:FaceCandidate[]):FaceDetection {
  return {...detection(),version:"mediapipe-landmarks-v1",modelSha256:LANDMARK_MODEL_SHA256,
    detectorModelSha256:FACE_MODEL_SHA256,skippedFaces:0,faces};
}
describe("R30 parameter contract",()=>{
  it("preserves legacy identity and accepts zero-default controls without appearance policy",()=>{
    const r=defaultRecipe();expect(recipeEditError(r)).toBe("");r.geometry.targets=[target()];expect(recipeEditError(r)).toBe("");expect(r.geometry.targets[0]!.amount).toBe(0);
  });
  it("maps seven mesh targets into one person and never silently adds body detection",()=>{
    const a=faceTargets(face()),b=faceTargets(face("face-2"));expect(a).toHaveLength(7);expect(a.every(t=>t.amount===0&&t.groupId==="face-shape-face-1")).toBe(true);expect(targetsError([...a,...b])).toBe("");
    for(const t of a)expect(t.anchors).toEqual(FEATURE_INFO[t.feature].mesh.map(i=>face().mesh![i]));
    a[0]!.anchors[0]![0]=0;expect(face().mesh![234]![0]).not.toBe(0);
    expect(faceTargets({...face(),mesh:undefined})).toEqual([]);expect(faceTargets({...face(),mesh:[[0,0]]})).toEqual([]);
  });
  it.each(Object.keys(target()))("requires %s",key=>{const t:any=target();delete t[key];expect(targetsError([t])).not.toBe("");});
  it.each([null,{},[],true,"face",{...target(),kind:"FUTURE"},{...target(),extra:1},{...target(),id:""},{...target(),id:"🙂".repeat(101)},{...target(),groupId:"\u0085"},{...target(),enabled:1},{...target(),version:true},{...target(),feature:"constructor"},{...target(),anchors:[[.2,.2],[.2,.2]]},{...target(),anchors:[[true,0],[1,1]]},{...target(),anchors:[[0,0],[1,Infinity]]},{...target(),anchors:[[0,0],[1,NaN]]}])("rejects malformed target %j",t=>expect(targetsError([t])).not.toBe(""));
  it.each([true,false,null,NaN,Infinity,"0",{},[],1.01,-1.01])("rejects invalid amount %j",amount=>expect(targetsError([{...target(),amount,enabled:false}])).not.toBe(""));
  it("bounds count and requires independent IDs and group-feature combinations",()=>{
    const a=Array.from({length:32},(_,i)=>({...target(),id:String(i),groupId:String(i)}));expect(targetsError(a)).toBe("");expect(targetsError([...a,target()])).not.toBe("");expect(targetsError([target(),{...target(),id:"another"}])).not.toBe("");expect(targetsError([{...target(),id:"🙂".repeat(100)}])).toBe("");
  });
});
let pinia:ReturnType<typeof createPinia>;
beforeEach(async()=>{
  vi.useFakeTimers();pinia=createPinia();setActivePinia(pinia);const storage=new Map();
  vi.stubGlobal("localStorage",{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)});
  const ws=useWorkspace();ws.projectId="project";ws.mode="studio";ws.capabilities={tools:["PARAMETRIC_RESHAPE","FACE_LANDMARKS"].map(toolId=>({toolId,availability:"READY",implementationState:"IMPLEMENTED",reason:""})),worker:{}};
  vi.spyOn(api,"photo").mockImplementation(async id=>clone(photoFixture(id).photo));vi.spyOn(api,"revisions").mockImplementation(async id=>({items:[clone(photoFixture(id).revision)]}));vi.spyOn(api,"cancel").mockResolvedValue({} as Job);
  await useEditor().open("p1");
});
afterEach(async()=>{for(const doc of Object.values(useEditor().documents))if(doc.dirty)await recipeHash(doc.draft);await setImmediate();disposePinia(pinia);vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
function prepare(faces=[face()]){
  const result=fineDetection(faces);
  useFaceDetection().detection=result;
  expect(faceDetectionError(result,{sourceSha256:result.sourceSha256,width:342,height:512})).toBe("");
  return vi.spyOn(useFaceDetection(),"prepareFineDetection").mockResolvedValue({jobId:"fixture-fine",detection:result,isCurrent:()=>true});
}
describe("R30 shared parameter draft",()=>{
  it("locates zero-value controls as one undoable edit and preserves prior manual points",async()=>{
    const shape=useParametricGeometry(),editor=useEditor();prepare();const before=clone(editor.active!.draft);expect(await shape.detect()).toBe(true);expect(shape.targets).toHaveLength(7);expect(shape.targets.every(t=>t.amount===0)).toBe(true);editor.undoDraft();expect(editor.active!.draft).toEqual(before);editor.redoDraft();expect(shape.targets).toHaveLength(7);
  });
  it("changes strength immediately, isolates people, and supports undo/redo and duplicate detection",async()=>{
    const s=useParametricGeometry(),e=useEditor();prepare([face(),face("face-2")]);await s.detect();const other=clone(s.targets.slice(7));expect(s.amount(s.targets[0]!.id,-.4)).toBe(true);expect(s.targets[0]!.amount).toBe(-.4);expect(s.targets.slice(7)).toEqual(other);e.undoDraft();expect(s.targets[0]!.amount).toBe(0);e.redoDraft();expect(s.targets[0]!.amount).toBe(-.4);expect(await s.detect()).toBe(false);expect(s.targets).toHaveLength(14);expect(s.targets[0]!.amount).toBe(-.4);
  });
  it("creates explicit manual body target and calibrates the selected pair only",()=>{
    const s=useParametricGeometry(),e=useEditor();s.addBody("WAIST");expect(s.editing).toBe(true);expect(s.selected?.amount).toBe(0);expect(s.anchor(0,[.23,.48])).toBe(true);expect(s.selected?.anchors).toEqual([[.23,.48],[.6,.5]]);e.undoDraft();expect(s.selected?.anchors[0]).toEqual([.4,.5]);s.amount(s.selectedId,.5);s.reset();expect(s.selected?.amount).toBe(0);s.remove();expect(s.targets).toHaveLength(0);
  });
  it("rejects malformed edits atomically and keeps targets when capabilities disappear",()=>{
    const s=useParametricGeometry();s.addBody("WAIST");const before=clone(s.targets);expect(s.anchor(0,[.6,.5])).toBe(false);expect(s.targets).toEqual(before);useWorkspace().capabilities!.tools=[];expect(s.amount(s.selectedId,.5)).toBe(false);expect(s.targets).toEqual(before);
  });
  it.each(["photo","draft","basis","stale"])("discards late detection after %s changes",async change=>{
    const s=useParametricGeometry(),e=useEditor();let resolve!:(value:any)=>void;vi.spyOn(useFaceDetection(),"prepareFineDetection").mockReturnValue(new Promise(r=>{resolve=r}));const work=s.detect();
    if(change==="photo")await e.open("p2");if(change==="draft")e.color("exposureEv",.4);if(change==="basis")e.active!.basisId="other";
    resolve({detection:fineDetection([face()]),isCurrent:()=>change!=="stale"&&change!=="basis"});expect(await work).toBe(false);expect(s.targets).toHaveLength(0);if(change==="draft")expect(e.active!.draft.colorNodes[0]!.params.exposureEv).toBe(.4);
  });
  it.each(["mode","mask","reshape","overlay","crop"])("exits calibration when %s editing starts",which=>{
    const s=useParametricGeometry();s.addBody("WAIST");expect(s.editing).toBe(true);
    if(which==="mode")useWorkspace().mode="creative";if(which==="mask")useMasks().editing=true;if(which==="reshape")useReshape().editing=true;if(which==="overlay")useOverlays().editing=true;if(which==="crop")useEditor().active!.cropEditing=true;expect(s.editing).toBe(false);
  });
  it("adds a chosen person when a large group exceeds combined capacity",async()=>{const s=useParametricGeometry();prepare(Array.from({length:6},(_,i)=>face("face-"+(i+1))));expect(await s.detect()).toBe(false);expect(s.targets).toHaveLength(0);expect(await s.detect("face-3")).toBe(true);expect(s.targets).toHaveLength(7);expect(s.targets.every(t=>t.groupId==="face-shape-face-3")).toBe(true);});
  it("leaves document intact when adding faces would exceed capacity",async()=>{
    const s=useParametricGeometry(),e=useEditor();e.update(r=>{r.geometry.targets=Array.from({length:30},(_,i)=>({...target(),id:String(i),groupId:String(i)}))});const before=clone(e.active!.draft);prepare();expect(await s.detect()).toBe(false);expect(e.active!.draft).toEqual(before);expect(s.error).toContain("32");
  });
});


describe("R43 person labels follow current detection ownership",()=>{
  it("retains the actual ordinal when adding a subset in a different order",async()=>{
    const s=useParametricGeometry();prepare([face(),face("face-2"),face("face-3")]);
    expect(await s.detect("face-3")).toBe(true);
    expect(s.personGroups).toEqual([{id:"face-shape-face-3",confirmed:true,label:"人物 3"}]);
    expect(await s.detect("face-1")).toBe(true);
    expect(s.personGroups.map(g=>g.label)).toEqual(["人物 3","人物 1"]);
  });
  it("keeps the remaining person's ordinal after removal, undo and redo",async()=>{
    const s=useParametricGeometry(),e=useEditor();prepare([face(),face("face-2"),face("face-3")]);
    await s.detect("face-1");await s.detect("face-3");
    e.update(r=>{r.geometry.targets=r.geometry.targets.filter(t=>t.groupId!=="face-shape-face-1");});
    expect(s.personGroups.map(g=>g.label)).toEqual(["人物 3"]);
    e.undoDraft();expect(s.personGroups.map(g=>g.label)).toEqual(["人物 1","人物 3"]);
    e.redoDraft();expect(s.personGroups.map(g=>g.label)).toEqual(["人物 3"]);
  });
  it("updates cached labels as soon as an expired detection is cleared",async()=>{
    const s=useParametricGeometry(),f=useFaceDetection();prepare([face()]);await s.detect();
    expect(s.personGroups[0]!.confirmed).toBe(true);const draft=clone(useEditor().active!.draft);
    f.detection=null;expect(s.personGroups).toEqual([{id:"face-shape-face-1",confirmed:false,label:"待确认分组 1"}]);
    expect(useEditor().active!.draft).toEqual(draft);
  });
  it("does not relabel old targets as current people when identical IDs are redetected",async()=>{
    const s=useParametricGeometry(),f=useFaceDetection(),current=ref(true),result=fineDetection([face()]);
    f.detection=result;vi.spyOn(f,"prepareFineDetection").mockResolvedValue({jobId:"fixture-fine",detection:result,isCurrent:()=>current.value});
    await s.detect();expect(s.personGroups[0]!.confirmed).toBe(true);current.value=false;
    f.detection=clone(result);expect(s.personGroups[0]!.confirmed).toBe(false);
    expect(s.personGroups[0]!.label).toBe("待确认分组 1");
  });
  it("does not infer identity from historical or custom group IDs",()=>{
    const s=useParametricGeometry(),e=useEditor(),f=useFaceDetection();f.detection=fineDetection([face()]);
    e.update(r=>{r.geometry.targets=faceTargets(face());});
    expect(s.personGroups[0]!.label).toBe("待确认分组 1");
    e.update(r=>{r.geometry.targets=r.geometry.targets.map(t=>({...t,groupId:"custom-person"}));});
    expect(s.personGroups).toEqual([{id:"custom-person",confirmed:false,label:"待确认分组 1"}]);
  });
  it("requires every target in a group to share valid provenance",async()=>{
    const s=useParametricGeometry(),e=useEditor();prepare([face()]);await s.detect();
    expect(s.personGroups[0]!.confirmed).toBe(true);
    e.update(r=>{r.geometry.targets[0]!.id="restored-target";});
    expect(s.personGroups[0]!.confirmed).toBe(false);
    e.undoDraft();expect(s.personGroups[0]!.confirmed).toBe(true);
  });
  it("marks modified detection evidence unconfirmed and leaves manual body labels separate",async()=>{
    const s=useParametricGeometry();prepare([face()]);await s.detect();s.addBody("WAIST");
    expect(s.personGroups).toHaveLength(1);expect(s.personGroups[0]!.confirmed).toBe(true);
    useFaceDetection().detection!.faces[0]!.confidence=.98;
    expect(s.personGroups[0]!.confirmed).toBe(false);
  });
  it("preserves the same confirmed labels and draft across the two modes",async()=>{
    const s=useParametricGeometry(),w=useWorkspace(),e=useEditor();prepare([face(),face("face-2")]);await s.detect("face-2");
    const draft=clone(e.active!.draft);w.mode="creative";expect(s.personGroups[0]!.label).toBe("人物 2");
    w.mode="studio";expect(s.personGroups[0]!.label).toBe("人物 2");expect(e.active!.draft).toEqual(draft);
  });
});
