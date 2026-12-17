import {afterEach,beforeEach,describe,it,expect,vi} from "vitest";
import {createPinia,setActivePinia,disposePinia} from "pinia";
import {setImmediate} from "node:timers/promises";
import {api} from "../src/api/client";
import type {GeometryTarget,ManualControlPoint,Job,Recipe} from "../src/api/types";
import {clone,recipeHash} from "../src/domain/recipe";
import {LANDMARK_MODEL_SHA256} from "../src/domain/face-landmarks";
import {FACE_MODEL_SHA256} from "../src/domain/face-detection";
import {useEditor} from "../src/stores/editor";
import {useWorkspace} from "../src/stores/workspace";
import {useUi} from "../src/stores/ui";
import {useParametricGeometry} from "../src/stores/parametric-geometry";
import {useReshape} from "../src/stores/reshape";
import {useFaceDetection} from "../src/stores/face-detection";
import {detection,photoFixture} from "./face-detection.fixture";
const manual=(patch:Partial<ManualControlPoint>={}):ManualControlPoint=>({id:"hand",kind:"TRANSLATE",version:1,enabled:true,x:.7,y:.6,dx:.04,dy:0,radius:.15,strength:.5,...patch});
const facial=(patch:Partial<GeometryTarget>={}):GeometryTarget=>({id:"face",kind:"PAIRED_RESHAPE",version:1,enabled:true,groupId:"face-shape-face-1",feature:"FACE_WIDTH",anchors:[[.17,.17],[.23,.17]],amount:.2,...patch});
const body=(patch:Partial<GeometryTarget>={}):GeometryTarget=>({...facial(),id:"body",groupId:"body-waist",feature:"WAIST",anchors:[[.4,.5],[.6,.5]],...patch});
let pinia:ReturnType<typeof createPinia>,initial:Recipe;
beforeEach(async()=>{
 vi.useFakeTimers();pinia=createPinia();setActivePinia(pinia);const storage=new Map<string,string>();
 vi.stubGlobal("localStorage",{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)});
 const ws=useWorkspace();ws.projectId="project";ws.mode="studio";ws.capabilities={tools:["PARAMETRIC_RESHAPE","FACE_LANDMARKS"].map(toolId=>({toolId,availability:"READY",implementationState:"IMPLEMENTED",reason:""})),worker:{}};
 initial=clone(photoFixture().revision.recipe);
 vi.spyOn(api,"photo").mockImplementation(async id=>{const f=photoFixture(id);f.revision.recipe=clone(initial);return clone(f.photo);});
 vi.spyOn(api,"revisions").mockImplementation(async id=>{const f=photoFixture(id);f.revision.recipe=clone(initial);return {items:[f.revision]};});
 vi.spyOn(api,"cancel").mockResolvedValue({} as Job);
 await useEditor().open("p1");
});
afterEach(async()=>{for(const doc of Object.values(useEditor().documents))if(doc.dirty)await recipeHash(doc.draft);await setImmediate();disposePinia(pinia);vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
async function locate(){
 const d=detection();d.faces=d.faces.slice(0,1).map(f=>({...f,mesh:Array.from({length:478},(_,j)=>[.17+(j%10)*.004,.16+Math.floor(j/10)*.002] as [number,number])}));
 Object.assign(d,{version:"mediapipe-landmarks-v1",modelSha256:LANDMARK_MODEL_SHA256,detectorModelSha256:FACE_MODEL_SHA256,skippedFaces:0});
 vi.spyOn(useFaceDetection(),"prepareFineDetection").mockResolvedValue({jobId:"fixture-fine",detection:d,isCurrent:()=>true});
 const s=useParametricGeometry();expect(await s.detect()).toBe(true);return s.targets[0]!.id;
}
async function settle(){const e=useEditor();await recipeHash(e.active!.draft);await setImmediate();return snapshot();}
function snapshot(){const e=useEditor(),d=e.active!;return {draft:clone(d.draft),hash:d.hash,generation:d.generation,previewGeneration:d.previewGeneration,ticket:clone(d.ticket??null),undo:e.canUndoDraft,redo:e.canRedoDraft};}
async function mixedHistory(){initial.geometry={targets:[facial(),body()],manualControlPoints:[manual()]};await useEditor().open("p2");}
describe("R37 ordered geometry mutations at the shared editor boundary",()=>{
 it.each(["body","manual"] as const)("rejects automatic face then %s without consuming redo or changing preview",async kind=>{
  const e=useEditor(),s=useParametricGeometry(),r=useReshape(),id=await locate();expect(s.amount(id,.2)).toBe(true);
  if(kind==="body")s.addBody("WAIST");
  e.color("exposureEv",.3);e.undoDraft();const before=await settle();expect(before.redo).toBe(true);
  const ok=kind==="body"?s.amount(s.selectedId,.5):r.commit(manual());
  expect(ok).toBe(false);expect(snapshot()).toEqual(before);expect(kind==="body"?s.error:r.message).toContain("归零");
  e.redoDraft();expect(e.active!.draft.colorNodes[0]!.params.exposureEv).toBe(.3);
  expect(e.active!.draft.geometry.manualControlPoints).toHaveLength(0);
  expect(e.active!.draft.geometry.targets.filter(t=>t.feature==="WAIST").every(t=>t.amount===0)).toBe(true);
 });
 it.each(["body","manual"] as const)("rejects %s then face at shared boundary even without target session",async kind=>{
  const e=useEditor();expect(e.update(r=>{if(kind==="body")r.geometry.targets.push(body());else r.geometry.manualControlPoints.push(manual());})).toBe(true);
  const before=await settle();expect(e.update(r=>r.geometry.targets.push(facial()))).toBe(false);expect(snapshot()).toEqual(before);expect(useUi().error).toContain("归零");
 });
 it("rejects enabling a saved manual point, but allows recording zero points",async()=>{
  const e=useEditor(),s=useParametricGeometry(),r=useReshape(),id=await locate();s.amount(id,.2);
  expect(r.commit(manual({enabled:false}))).toBe(true);const before=await settle();r.enabled(true);expect(snapshot()).toEqual(before);expect(r.message).toContain("归零");
  expect(r.commit(manual({id:"zero",strength:0}))).toBe(true);expect(e.active!.draft.geometry.manualControlPoints).toHaveLength(2);
 });
 it("rejects a target with face semantics hidden behind another group name",async()=>{
  initial.geometry.targets.push(facial({groupId:"custom-owner"}));
  const e=useEditor();await e.open("p2");
  const before=await settle();expect(useReshape().commit(manual())).toBe(false);expect(snapshot()).toEqual(before);
 });
 it("allows manual work after explicit face disable and preserves draft undo/redo",async()=>{
  const e=useEditor(),s=useParametricGeometry(),r=useReshape(),id=await locate();s.amount(id,.2);
  expect(s.commit({...s.targets.find(t=>t.id===id)!,enabled:false})).toBe(true);expect(r.commit(manual())).toBe(true);const final=clone(e.active!.draft);
  e.undoDraft();expect(r.points).toHaveLength(0);e.redoDraft();expect(e.active!.draft).toEqual(final);
  const before=await settle();expect(s.commit({...s.targets.find(t=>t.id===id)!,enabled:true})).toBe(false);expect(snapshot()).toEqual(before);
 });
 it("does not rewrite historical mixed recipes and allows unrelated color and crop edits",async()=>{
  await mixedHistory();const e=useEditor(),geometry=clone(e.active!.draft.geometry);expect(e.active!.dirty).toBe(false);
  e.color("exposureEv",.4);e.rotate();expect(e.active!.draft.geometry).toEqual(geometry);
  e.undoDraft();e.undoDraft();expect(e.active!.draft).toEqual(initial);e.redoDraft();expect(e.active!.draft.geometry).toEqual(geometry);
 });
 it("blocks active historical manual/body tweaks with locally visible reasons",async()=>{
  await mixedHistory();const e=useEditor(),s=useParametricGeometry(),r=useReshape();r.select("hand");
  const before=await settle();r.parameter("radius",.2);expect(snapshot()).toEqual(before);expect(r.message).toContain("归零");
  expect(s.amount("body",.3)).toBe(false);expect(snapshot()).toEqual(before);expect(s.error).toContain("归零");
 });
 it("allows historical conflict reduction and exact undo/redo back to existing state",async()=>{
  await mixedHistory();const e=useEditor(),s=useParametricGeometry(),r=useReshape();const original=clone(e.active!.draft);
  r.select("hand");r.enabled(false);expect(r.selected!.enabled).toBe(false);s.select("body");s.reset();expect(s.selected!.amount).toBe(0);
  e.undoDraft();e.undoDraft();expect(e.active!.draft).toEqual(original);e.redoDraft();e.redoDraft();expect(s.selected!.amount).toBe(0);
  s.select("face");s.remove();expect(r.commit(manual())).toBe(true);
 });
 it("allows restoring zero displacement in an otherwise mixed legacy recipe",async()=>{
  await mixedHistory();expect(useReshape().commit(manual({dx:0,dy:0}))).toBe(true);expect(useReshape().points[0]!.dx).toBe(0);
 });
 it("keeps both modes on the same gate without losing professional-only parameters",async()=>{
  await mixedHistory();const e=useEditor(),w=useWorkspace();const before=await settle();w.mode="creative";expect(e.update(r=>{r.geometry.manualControlPoints[0]!.strength=.8;})).toBe(false);expect(snapshot()).toEqual(before);w.mode="studio";expect(e.active!.draft.geometry).toEqual(initial.geometry);
 });
});
