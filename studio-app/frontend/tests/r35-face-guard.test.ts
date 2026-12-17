import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {createPinia,setActivePinia,disposePinia} from "pinia";
import {setImmediate} from "node:timers/promises";
import {faceInfluence,faceGuardCanvases,automaticFaceGuardError,faceTargets} from "../src/domain/parametric-geometry";
import {FACE_MODEL_SHA256} from "../src/domain/face-detection";
import {LANDMARK_MODEL_SHA256} from "../src/domain/face-landmarks";
import {clone,recipeHash} from "../src/domain/recipe";
import {useEditor} from "../src/stores/editor";
import {useWorkspace} from "../src/stores/workspace";
import {useParametricGeometry} from "../src/stores/parametric-geometry";
import {useFaceDetection} from "../src/stores/face-detection";
import {api} from "../src/api/client";
import {detection,photoFixture} from "./face-detection.fixture";
import type {FaceDetection,GeometryTarget,Job} from "../src/api/types";
const source={sourceSha256:"0".repeat(64),width:1001,height:1001};
function result(neighborX=.8):FaceDetection{
 const d=detection();return {...d,width:1001,height:1001,version:"mediapipe-landmarks-v1",modelSha256:LANDMARK_MODEL_SHA256,detectorModelSha256:FACE_MODEL_SHA256,skippedFaces:0,
 faces:d.faces.map((f,i)=>({...f,x:i?neighborX:.1,y:.4,width:.1,height:.2,mesh:Array.from({length:478},(_,j)=>[.12+(j%20)*.002+(i?.6:0),.42+Math.floor(j/20)*.002] as [number,number])}))};
}
function target(amount=1):GeometryTarget{return {id:"a",groupId:"face-shape-face-1",feature:"FACE_WIDTH",kind:"PAIRED_RESHAPE",version:1,enabled:true,anchors:[[.2,.5],[.4,.5]],amount};}
const guard=(t=target(),d=result())=>automaticFaceGuardError([t],[],d,source);
describe("R35 physical influence",()=>{
 it("uses moved centers beyond the anchor box and fixed radius",()=>{const p=faceInfluence(target(),1001,1001);expect(p[0]!.x).toBeCloseTo(184);expect(p[1]!.x).toBeCloseTo(416);expect(p[0]!.radius).toBeCloseTo(90);expect(faceInfluence(target(.1),1001,1001)[0]!.radius).toBeCloseTo(90);expect(guard(target(),result(.49))).toContain("拒绝");});
 it("uses pixel aspect ratio, not normalized circles",()=>{const p=faceInfluence(target(),2001,1001);expect(p[1]!.x).toBeCloseTo(832);expect(p[1]!.radius).toBeCloseTo(180);});
 it("uses only the chin endpoint and clamps radius",()=>{expect(faceInfluence({...target(),feature:"CHIN_LENGTH"},1001,1001)).toHaveLength(1);expect(faceInfluence({...target(),anchors:[[0,0],[1,1]]},1001,1001)[0]!.radius).toBe(250.25);expect(faceInfluence({...target(),anchors:[[.2,.5],[.20002,.5]]},1001,1001)[0]!.radius).toBeCloseTo(6.006);});
 it("zero and disabled are true no-ops",()=>{expect(faceInfluence(target(0),1001,1001)).toEqual([]);expect(faceInfluence({...target(),enabled:false},1001,1001)).toEqual([]);});
 it("allows a smaller amount when the entire sampling footprint clears",()=>{expect(guard(target(),result(.53))).toContain("拒绝");expect(guard(target(.01),result(.53))).toBe("");});
 it("allows a distant person and rejects unknown owner and stale/incomplete detection",()=>{expect(guard()).toBe("");expect(guard({...target(),groupId:"face-shape-face-9"})).toContain("不匹配");expect(guard(target(),{...result(),sourceSha256:"1".repeat(64)})).toContain("定位");expect(guard(target(),{...result(),skippedFaces:1})).toContain("完整范围");});
 it("rejects manual and cross-person interacting geometry",()=>{const m={id:"m",kind:"TRANSLATE" as const,version:1 as const,enabled:true,x:.8,y:.5,dx:.01,dy:0,radius:.1,strength:1};expect(automaticFaceGuardError([target()],[m],result(),source)).toContain("手动");const b={...target(),id:"b",groupId:"face-shape-face-2",anchors:[[.58,.5],[.7,.5]] as [number,number][]};expect(automaticFaceGuardError([target(),b],[],result(),source)).toContain("叠加");});
 it("rejects tangency conservatively and four-point eyes use four disks",()=>{const a=target();const disk=faceInfluence(a,1001,1001)[1]!;const near=result((disk.x+disk.sampleRadius)/1000);expect(guard(a,near)).toContain("拒绝");expect(faceInfluence({...a,feature:"EYE_WIDTH",anchors:[[.1,.5],[.15,.5],[.2,.5],[.25,.5]]},1001,1001)).toHaveLength(4);});
 it("rejects source dimensions and inactive manual points do not block",()=>{expect(guard(target(),{...result(),height:1000})).toContain("定位");const m={id:"m",kind:"TRANSLATE" as const,version:1 as const,enabled:false,x:.8,y:.5,dx:.01,dy:0,radius:.1,strength:1};expect(automaticFaceGuardError([target()],[m],result(),source)).toBe("");});
 it("covers FAST thumbnail sizes and extreme aspect ratios",()=>{const sizes=faceGuardCanvases(3000,2000);expect(sizes).toContainEqual([1600,1066]);expect(sizes).toContainEqual([1600,1067]);expect(sizes).toContainEqual([64,42]);expect(sizes).toContainEqual([64,43]);expect(faceGuardCanvases(1,2000).every(([w,h])=>w>=1&&h>=1)).toBe(true);});
});
let pinia:ReturnType<typeof createPinia>;
beforeEach(async()=>{vi.useFakeTimers();pinia=createPinia();setActivePinia(pinia);vi.stubGlobal("localStorage",{getItem:()=>null,setItem:()=>{},removeItem:()=>{}});const ws=useWorkspace();ws.projectId="project";ws.mode="studio";ws.capabilities={tools:["PARAMETRIC_RESHAPE","FACE_LANDMARKS"].map(toolId=>({toolId,availability:"READY",implementationState:"IMPLEMENTED",reason:""})),worker:{}};
 vi.spyOn(api,"photo").mockImplementation(async id=>clone(photoFixture(id).photo));vi.spyOn(api,"revisions").mockImplementation(async id=>({items:[clone(photoFixture(id).revision)]}));vi.spyOn(api,"cancel").mockResolvedValue({} as Job);await useEditor().open("p1");});
afterEach(async()=>{for(const d of Object.values(useEditor().documents))if(d.dirty)await recipeHash(d.draft);await setImmediate();disposePinia(pinia);vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
function prep(){const d=result(.24);d.width=342;d.height=512;vi.spyOn(useFaceDetection(),"prepareFineDetection").mockResolvedValue({jobId:"fixture-fine",detection:d,isCurrent:()=>true});return d;}
describe("R35 atomic store guard",()=>{
 it("rejects overlap without touching draft identity, redo, or target values; zero remains possible",async()=>{const e=useEditor(),s=useParametricGeometry();prep();expect(await s.detect()).toBe(true);const t=s.targets[0]!;const before=e.active!.draft,copy=clone(before),undo=e.canUndoDraft,redo=e.canRedoDraft;expect(s.commit({...t,anchors:[[.15,.5],[.24,.5]],amount:1})).toBe(false);expect(e.active!.draft).toBe(before);expect(e.active!.draft).toEqual(copy);expect(e.canUndoDraft).toBe(undo);expect(e.canRedoDraft).toBe(redo);expect(s.error).toContain("拒绝");expect(s.amount(t.id,0)).toBe(true);});
 it("rejects expired detection while allowing disable and clearing stale success text",async()=>{const e=useEditor(),s=useParametricGeometry();const d=prep();d.faces[1]!.x=.8;expect(await s.detect()).toBe(true);vi.mocked(useFaceDetection().prepareFineDetection).mock.results[0]!.value.then((p:any)=>{p.isCurrent=()=>false;});await Promise.resolve();const before=e.active!.draft;expect(s.amount(s.targets[0]!.id,.1)).toBe(false);expect(e.active!.draft).toBe(before);expect(s.message).toBe("");expect(s.commit({...s.targets[0]!,enabled:false})).toBe(true);});
 it("does not bind a restored target to a newly ordered face ID",()=>{const e=useEditor(),s=useParametricGeometry();e.update(r=>{r.geometry.targets=[target(0)]});const before=e.active!.draft;expect(s.amount("a",.2)).toBe(false);expect(e.active!.draft).toBe(before);expect(s.error).toContain("对应关系");expect(s.commit({...s.targets[0]!,enabled:false})).toBe(true);});
 it("permits a valid safe person then supports undo and redo",async()=>{const e=useEditor(),s=useParametricGeometry();const d=prep();d.faces[1]!.x=.8;expect(await s.detect("face-1")).toBe(true);expect(s.amount(s.targets[0]!.id,.1)).toBe(true);e.undoDraft();expect(s.targets[0]!.amount).toBe(0);e.redoDraft();expect(s.targets[0]!.amount).toBe(.1);});
});

// Generated from unchanged worker control_points; provenance in staged worker-parity.json.
it("matches 27 offline worker control-point fixtures",()=>{const cases=[{"target":{"id":"a","groupId":"face-shape-face-1","feature":"FACE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.2,0.5],[0.4,0.5]],"amount":-1},"width":1001,"height":1001,"points":[{"x":216,"y":500,"radius":90.00000000000001},{"x":384,"y":500,"radius":90.00000000000001}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"FACE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.2,0.5],[0.4,0.5]],"amount":0.01},"width":1001,"height":1001,"points":[{"x":199.84,"y":500,"radius":90.00000000000001},{"x":400.16,"y":500,"radius":90.00000000000001}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"FACE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.2,0.5],[0.4,0.5]],"amount":1},"width":1001,"height":1001,"points":[{"x":184,"y":500,"radius":90.00000000000001},{"x":416,"y":500,"radius":90.00000000000001}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"FACE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.2,0.5],[0.4,0.5]],"amount":-1},"width":2001,"height":1001,"points":[{"x":432,"y":500,"radius":180.00000000000003},{"x":768,"y":500,"radius":180.00000000000003}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"FACE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.2,0.5],[0.4,0.5]],"amount":0.01},"width":2001,"height":1001,"points":[{"x":399.68,"y":500,"radius":180.00000000000003},{"x":800.32,"y":500,"radius":180.00000000000003}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"FACE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.2,0.5],[0.4,0.5]],"amount":1},"width":2001,"height":1001,"points":[{"x":368,"y":500,"radius":180.00000000000003},{"x":832,"y":500,"radius":180.00000000000003}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"FACE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.2,0.5],[0.4,0.5]],"amount":-1},"width":43,"height":64,"points":[{"x":9.072000000000001,"y":31.5,"radius":3.78},{"x":16.128,"y":31.5,"radius":3.78}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"FACE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.2,0.5],[0.4,0.5]],"amount":0.01},"width":43,"height":64,"points":[{"x":8.39328,"y":31.5,"radius":3.78},{"x":16.806720000000002,"y":31.5,"radius":3.78}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"FACE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.2,0.5],[0.4,0.5]],"amount":1},"width":43,"height":64,"points":[{"x":7.728000000000001,"y":31.5,"radius":3.78},{"x":17.472,"y":31.5,"radius":3.78}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"CHIN_LENGTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.5,0.1],[0.5,0.7]],"amount":-1},"width":1001,"height":1001,"points":[{"x":500,"y":679,"radius":132}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"CHIN_LENGTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.5,0.1],[0.5,0.7]],"amount":0.01},"width":1001,"height":1001,"points":[{"x":500,"y":700.21,"radius":132}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"CHIN_LENGTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.5,0.1],[0.5,0.7]],"amount":1},"width":1001,"height":1001,"points":[{"x":500,"y":721,"radius":132}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"CHIN_LENGTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.5,0.1],[0.5,0.7]],"amount":-1},"width":2001,"height":1001,"points":[{"x":1000,"y":679,"radius":132}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"CHIN_LENGTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.5,0.1],[0.5,0.7]],"amount":0.01},"width":2001,"height":1001,"points":[{"x":1000,"y":700.21,"radius":132}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"CHIN_LENGTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.5,0.1],[0.5,0.7]],"amount":1},"width":2001,"height":1001,"points":[{"x":1000,"y":721,"radius":132}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"CHIN_LENGTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.5,0.1],[0.5,0.7]],"amount":-1},"width":43,"height":64,"points":[{"x":21,"y":42.776999999999994,"radius":8.315999999999999}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"CHIN_LENGTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.5,0.1],[0.5,0.7]],"amount":0.01},"width":43,"height":64,"points":[{"x":21,"y":44.113229999999994,"radius":8.315999999999999}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"CHIN_LENGTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.5,0.1],[0.5,0.7]],"amount":1},"width":43,"height":64,"points":[{"x":21,"y":45.422999999999995,"radius":8.315999999999999}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"EYE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.1,0.3],[0.2,0.3],[0.6,0.3],[0.7,0.3]],"amount":-1},"width":1001,"height":1001,"points":[{"x":108,"y":300,"radius":45.00000000000001},{"x":192,"y":300,"radius":45.00000000000001},{"x":608,"y":300,"radius":44.99999999999999},{"x":692,"y":300,"radius":44.99999999999999}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"EYE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.1,0.3],[0.2,0.3],[0.6,0.3],[0.7,0.3]],"amount":0.01},"width":1001,"height":1001,"points":[{"x":99.92,"y":300,"radius":45.00000000000001},{"x":200.08,"y":300,"radius":45.00000000000001},{"x":599.92,"y":300,"radius":44.99999999999999},{"x":700.08,"y":300,"radius":44.99999999999999}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"EYE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.1,0.3],[0.2,0.3],[0.6,0.3],[0.7,0.3]],"amount":1},"width":1001,"height":1001,"points":[{"x":92,"y":300,"radius":45.00000000000001},{"x":208,"y":300,"radius":45.00000000000001},{"x":592,"y":300,"radius":44.99999999999999},{"x":708,"y":300,"radius":44.99999999999999}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"EYE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.1,0.3],[0.2,0.3],[0.6,0.3],[0.7,0.3]],"amount":-1},"width":2001,"height":1001,"points":[{"x":216,"y":300,"radius":90.00000000000001},{"x":384,"y":300,"radius":90.00000000000001},{"x":1216,"y":300,"radius":89.99999999999999},{"x":1384,"y":300,"radius":89.99999999999999}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"EYE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.1,0.3],[0.2,0.3],[0.6,0.3],[0.7,0.3]],"amount":0.01},"width":2001,"height":1001,"points":[{"x":199.84,"y":300,"radius":90.00000000000001},{"x":400.16,"y":300,"radius":90.00000000000001},{"x":1199.84,"y":300,"radius":89.99999999999999},{"x":1400.16,"y":300,"radius":89.99999999999999}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"EYE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.1,0.3],[0.2,0.3],[0.6,0.3],[0.7,0.3]],"amount":1},"width":2001,"height":1001,"points":[{"x":184,"y":300,"radius":90.00000000000001},{"x":416,"y":300,"radius":90.00000000000001},{"x":1184,"y":300,"radius":89.99999999999999},{"x":1416,"y":300,"radius":89.99999999999999}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"EYE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.1,0.3],[0.2,0.3],[0.6,0.3],[0.7,0.3]],"amount":-1},"width":43,"height":64,"points":[{"x":4.5360000000000005,"y":18.9,"radius":1.89},{"x":8.064,"y":18.9,"radius":1.89},{"x":25.535999999999998,"y":18.9,"radius":1.8899999999999997},{"x":29.064,"y":18.9,"radius":1.8899999999999997}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"EYE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.1,0.3],[0.2,0.3],[0.6,0.3],[0.7,0.3]],"amount":0.01},"width":43,"height":64,"points":[{"x":4.19664,"y":18.9,"radius":1.89},{"x":8.403360000000001,"y":18.9,"radius":1.89},{"x":25.19664,"y":18.9,"radius":1.8899999999999997},{"x":29.40336,"y":18.9,"radius":1.8899999999999997}]},{"target":{"id":"a","groupId":"face-shape-face-1","feature":"EYE_WIDTH","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"anchors":[[0.1,0.3],[0.2,0.3],[0.6,0.3],[0.7,0.3]],"amount":1},"width":43,"height":64,"points":[{"x":3.8640000000000003,"y":18.9,"radius":1.89},{"x":8.736,"y":18.9,"radius":1.89},{"x":24.864,"y":18.9,"radius":1.8899999999999997},{"x":29.735999999999997,"y":18.9,"radius":1.8899999999999997}]}];for(const c of cases){const points=faceInfluence(c.target as GeometryTarget,c.width,c.height);expect(points).toHaveLength(c.points.length);points.forEach((p,i)=>{expect(p.x).toBeCloseTo(c.points[i]!.x,10);expect(p.y).toBeCloseTo(c.points[i]!.y,10);expect(p.radius).toBeCloseTo(c.points[i]!.radius,10);});}});

// Frozen pre-optimization collision loop. Worker parity above validates its disks;
// this reference independently checks that the new broad phase never skips a hit.
function exactGuardRejects(targets:GeometryTarget[],d:FaceDetection,includeMesh=false):boolean {
 for(const [w,h] of faceGuardCanvases(d.width,d.height)){
  const points=targets.flatMap(t=>faceInfluence(t,w,h));
  for(const p of points)for(const f of d.faces){
   if(p.owner==="face-shape-"+f.id)continue;
   // Keep the frozen detector-only oracle available; the R49 variant extends
   // its rectangle with every point independently of the production broad phase.
   const xs=includeMesh?f.mesh!.map(p=>p[0]):[],ys=includeMesh?f.mesh!.map(p=>p[1]):[];
   const left=Math.min(f.x,...xs)*(w-1),right=Math.min(w-1,Math.max(f.x+f.width,...xs)*w),top=Math.min(f.y,...ys)*(h-1),bottom=Math.min(h-1,Math.max(f.y+f.height,...ys)*h);
   if(Math.hypot(Math.max(left-p.x,0,p.x-right),Math.max(top-p.y,0,p.y-bottom))<=p.sampleRadius)return true;
  }
  for(let i=0;i<points.length;i++)for(let j=i+1;j<points.length;j++){
   const a=points[i]!,b=points[j]!;
   if(a.owner!==b.owner&&Math.hypot(a.x-b.x,a.y-b.y)<=a.sampleRadius+b.sampleRadius)return true;
  }
 }
 return false;
}
function sizedResult(width:number,height:number):FaceDetection {
 const d=result();return {...d,width,height,detectorWidth:Math.min(width,1280),detectorHeight:Math.min(height,1280)};
}
const sizedGuard=(targets:GeometryTarget[],d:FaceDetection)=>automaticFaceGuardError(targets,[],d,{sourceSha256:d.sourceSha256,width:d.width,height:d.height});
describe("R35 full-canvas envelope cache",()=>{
 it("matches the mesh-union exhaustive pass and preserves all detector-only refusals across 96 boundary/aspect fixtures",()=>{
  let seed=35;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  let checked=0;
  for(const [w,h] of [[1,1],[1,2000],[2000,1],[64,65],[81,123],[1001,1001],[6250,4000],[4000,6250]])for(let n=0;n<12;n++){
   const d=sizedResult(w!,h!);for(const f of d.faces){f.x=random()*.85;f.y=random()*.85;f.width=.08;f.height=.08;}
   const make=(owner:string,id:string):GeometryTarget=>{
    const feature=n%3===0?"CHIN_LENGTH":n%3===1?"FACE_WIDTH":"EYE_WIDTH";
    const anchors:Array<[number,number]>=Array.from({length:feature==="EYE_WIDTH"?4:2},()=>[.02+random()*.96,.02+random()*.96]);
    return {...target(),id,groupId:owner,feature,anchors,amount:[-1,.001,1][n%3]!};
   };
   const targets=[make("face-shape-face-1","a"),make("face-shape-face-2","b")];
   const expected=exactGuardRejects(targets,d,true);
   if(exactGuardRejects(targets,d))expect(expected).toBe(true);
   expect(sizedGuard(targets,d)==="",JSON.stringify({w,h,n})).toBe(!expected);
   // A second call uses cached geometry while rechecking the current detection.
   expect(sizedGuard(targets,d)==="").toBe(!expected);checked++;
  }
  expect(checked).toBe(96);
 // This exhaustive pixel reference includes 25MP fixtures; it verifies equivalence,
 // not latency. Keep all fixtures and assertions on slower development machines.
 }, 30000);
 it("invalidates value keys for amount, mutable anchors and feature; owners remain uncached",()=>{
  const amount=target(.01),near=result(.53);expect(guard(amount,near)).toBe("");amount.amount=1;expect(guard(amount,near)).toContain("拒绝");
  const anchor=target();expect(guard(anchor)).toBe("");anchor.anchors[1]![0]=.73;expect(guard(anchor)).toContain("拒绝");anchor.anchors[1]![0]=.4;expect(guard(anchor)).toBe("");
  const feature={...target(),feature:"CHIN_LENGTH" as const};expect(guard(feature,result(.49))).toBe("");expect(guard({...feature,feature:"FACE_WIDTH"},result(.49))).toContain("拒绝");
  const owner=target();expect(guard(owner)).toBe("");owner.groupId="face-shape-face-2";expect(guard(owner)).toContain("拒绝");
 });
 it("rechecks changed boxes and malformed/incomplete detection even with warm envelopes",()=>{
  const d=result();expect(guard(target(),d)).toBe("");d.faces[1]!.x=.49;expect(guard(target(),d)).toContain("拒绝");d.faces[1]!.x=.8;expect(guard(target(),d)).toBe("");
  d.faces[0]!.mesh![0]![0]=NaN;expect(guard(target(),d)).toContain("定位");
  expect(guard(target(),{...result(),skippedFaces:1})).toContain("完整范围");
 });
 it("recomputes for changed pixel aspect ratio with the same anchors and amount",()=>{
  const a=sizedResult(1001,1001);Object.assign(a.faces[1]!,{x:.3,y:.7,width:.1,height:.1});
  a.faces[1]!.mesh=a.faces[1]!.mesh!.map(()=>[.35,.75]);
  const b={...a,width:2001,detectorWidth:1280};expect(exactGuardRejects([target()],a)).toBe(false);expect(exactGuardRejects([target()],b)).toBe(true);
  expect(sizedGuard([target()],a)).toBe("");expect(sizedGuard([target()],b)).toContain("拒绝");expect(sizedGuard([target()],a)).toBe("");
 });
 it("falls back for overlapping boxes without treating box overlap as rejection",()=>{
  const d=result(.5);Object.assign(d.faces[1]!,{y:.6,height:.1});
  d.faces[1]!.mesh=d.faces[1]!.mesh!.map(()=>[.55,.65]);
  const p=faceInfluence(target(),64,64)[1]!,f=d.faces[1]!;
  expect(p.x+p.sampleRadius).toBeGreaterThan(f.x*63);expect(p.y+p.sampleRadius).toBeGreaterThan(f.y*63);
  expect(exactGuardRejects([target()],d)).toBe(false);expect(guard(target(),d)).toBe("");
 });
 it("preserves outcomes after bounded target and dimension cache eviction",()=>{
  const d=sizedResult(64,64),t=target(.01);expect(sizedGuard([t],d)).toBe("");
  for(let n=0;n<260;n++)expect(sizedGuard([{...t,amount:.001+n*.003}],d)).toBe("");
  for(let n=0;n<6;n++){const next=sizedResult(65+n,67+n);expect(sizedGuard([t],next)==="").toBe(!exactGuardRejects([t],next));}
  expect(sizedGuard([t],d)).toBe("");d.faces[1]!.x=.49;expect(sizedGuard([{...t,amount:1}],d)).toContain("拒绝");
 });
});

it("keeps all six detected faces when adding two candidates and reports incomplete detection distinctly",async()=>{
 const e=useEditor(),s=useParametricGeometry(),d=result();d.width=342;d.height=512;d.detectorWidth=342;d.detectorHeight=512;
 d.faces=Array.from({length:6},(_,i)=>{const x=.1+(i%2)*.55,y=.1+Math.floor(i/2)*.27;return {id:"face-"+(i+1),x,y,width:.14,height:.16,confidence:.99-i*.01,
  landmarks:[[x+.03,y+.04],[x+.10,y+.04],[x+.065,y+.08],[x+.04,y+.12],[x+.09,y+.12]],
  mesh:Array.from({length:478},(_,j)=>[x+.02+(j%20)*.005,y+.02+Math.floor(j/20)*.005])};});
 vi.spyOn(useFaceDetection(),"prepareFineDetection").mockImplementation(async()=>({jobId:"fixture-fine",detection:d,isCurrent:()=>true}));
 expect(await s.detect()).toBe(false);expect(s.error).toContain("32");expect(s.targets).toHaveLength(0);
 expect(await s.detect("face-1")).toBe(true);expect(await s.detect("face-2")).toBe(true);expect(s.targets).toHaveLength(14);
 expect(s.amount(s.targets[0]!.id,.01)).toBe(true);e.undoDraft();expect(s.targets[0]!.amount).toBe(0);
 const before=e.active!.draft,undo=e.canUndoDraft,redo=e.canRedoDraft;
 // Face 3 has no added target but remains protected by the full detection.
 const cross={...s.targets[0]!,amount:1,anchors:[[.12,.42],[.22,.42]] as [number,number][]};
 expect(s.commit(cross)).toBe(false);expect(s.error).toContain("触及其他已检出人物");expect(e.active!.draft).toBe(before);expect(e.canUndoDraft).toBe(undo);expect(e.canRedoDraft).toBe(redo);
 d.skippedFaces=1;expect(s.commit(cross)).toBe(false);expect(s.error).toContain("对应关系");
 expect(e.active!.draft).toBe(before);expect(e.canUndoDraft).toBe(undo);expect(e.canRedoDraft).toBe(redo);
 // A new localization with incomplete results must still report the specific guard failure.
 expect(await s.detect("face-3")).toBe(true);
 const incomplete=e.active!.draft;
 expect(s.amount(s.selectedId,.1)).toBe(false);expect(s.error).toContain("部分已检出人脸缺少完整范围");
 expect(s.error).not.toContain("触及");expect(e.active!.draft).toBe(incomplete);
});
