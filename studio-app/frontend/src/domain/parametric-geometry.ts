import { faceDetectionError } from "./face-detection";
import type { FaceCandidate, FaceDetection, GeometryTarget, ManualControlPoint, ReshapeFeature } from "../api/types";
export const FEATURE_INFO: Record<ReshapeFeature, {label:string; count:number; mesh:number[]}> = {
  FACE_WIDTH:{label:"脸宽",count:2,mesh:[234,454]}, JAW_WIDTH:{label:"下颌宽度",count:2,mesh:[172,397]},
  CHIN_LENGTH:{label:"下巴长度",count:2,mesh:[10,152]}, EYE_WIDTH:{label:"眼睛宽度",count:4,mesh:[33,133,362,263]},
  EYE_HEIGHT:{label:"眼睛高度",count:4,mesh:[159,145,386,374]}, NOSE_WIDTH:{label:"鼻翼宽度",count:2,mesh:[98,327]},
  LIP_WIDTH:{label:"嘴唇宽度",count:2,mesh:[61,291]}, SHOULDERS:{label:"肩宽",count:2,mesh:[]},
  WAIST:{label:"腰宽",count:2,mesh:[]}, HIPS:{label:"胯宽",count:2,mesh:[]}, LIMB:{label:"四肢宽度",count:2,mesh:[]},
};
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const number=(v:unknown,lo:number,hi:number)=>typeof v==="number"&&Number.isFinite(v)&&v>=lo&&v<=hi;
const blank=/^[\u0009-\u000D\u001C-\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]*$/;
const validId=(v:unknown):v is string=>typeof v==="string"&&!blank.test(v)&&Array.from(v).length<=100;
export function targetsError(value:unknown):string {
  if(!Array.isArray(value)||value.length>32)return "参数调整最多32个目标。";
  const ids=new Set<string>(),groups=new Set<string>();
  for(const t of value){
    if(!obj(t)||t.kind!=="PAIRED_RESHAPE")return "不支持此几何目标（UNSUPPORTED_FEATURE），未忽略数据。";
    const keys=["id","kind","version","enabled","groupId","feature","anchors","amount"];
    if(Object.keys(t).length!==keys.length||keys.some(k=>!Object.hasOwn(t,k)))return "调整目标字段不完整或含未知字段。";
    if(!validId(t.id)||!validId(t.groupId)||ids.has(t.id))return "调整目标标识须唯一、非空且最多100字符。";
    if(typeof t.feature!=="string"||!Object.hasOwn(FEATURE_INFO,t.feature))return "不支持此五官或身体参数。";
    const group=JSON.stringify([t.groupId,t.feature]);if(groups.has(group))return "同组的参数目标不能重复。";
    ids.add(t.id);groups.add(group);
    if(t.version!==1||typeof t.enabled!=="boolean"||!number(t.amount,-1,1))return "调整版本、启用状态或强度无效。";
    if(!Array.isArray(t.anchors)||t.anchors.length!==FEATURE_INFO[t.feature as ReshapeFeature].count)return "调整锚点数量不正确。";
    for(const p of t.anchors)if(!Array.isArray(p)||p.length!==2||!number(p[0],0,1)||!number(p[1],0,1))return "锚点须位于原图范围内。";
    for(let i=0;i<t.anchors.length;i+=2)if(Math.hypot(t.anchors[i+1][0]-t.anchors[i][0],t.anchors[i+1][1]-t.anchors[i][1])<1e-5)return "两个锚点不能重合。";
  }
  return "";
}
export function faceTargets(face:FaceCandidate):GeometryTarget[]{
  if(!face.mesh||face.mesh.length!==478)return [];
  const groupId="face-shape-"+face.id;
  const out=(Object.entries(FEATURE_INFO) as [ReshapeFeature,typeof FEATURE_INFO[ReshapeFeature]][]).filter(([,v])=>v.mesh.length).map(([feature,v])=>({
    id:groupId+"-"+feature,kind:"PAIRED_RESHAPE" as const,version:1 as const,enabled:true,groupId,feature,
    anchors:v.mesh.map(i=>[...face.mesh![i]!] as [number,number]),amount:0,
  }));
  return targetsError(out)?[]:out;
}
export function bodyTarget(feature:ReshapeFeature):GeometryTarget {
  const groupId="body-"+crypto.randomUUID();
  return {id:groupId,groupId,kind:"PAIRED_RESHAPE",version:1,enabled:true,feature,anchors:[[.4,.5],[.6,.5]],amount:0};
}

/** Exact worker output disk, plus a conservative inverse-sampling footprint. */
export interface FaceInfluence { x:number; y:number; radius:number; sampleRadius:number; owner:string }
export function faceInfluence(t:GeometryTarget,width:number,height:number):FaceInfluence[]{
  if(!t.enabled||t.amount===0)return [];
  const short=Math.min(width,height),out:FaceInfluence[]=[];
  for(let i=0;i<t.anchors.length;i+=2){
    const a=t.anchors[i]!,b=t.anchors[i+1]!;
    const dx=(b[0]-a[0])*(width-1)/short,dy=(b[1]-a[1])*(height-1)/short,length=Math.hypot(dx,dy);
    if(!length)continue;
    const chin=t.feature==="CHIN_LENGTH",r=Math.max(.006,Math.min(.25,length*(chin?.22:.45)))*short;
    const distance=Math.min(length*(chin?.035:.08)*short,r*.25)*t.amount;
    for(const j of chin?[1]:[0,1]){
      const p=t.anchors[i+j]!,sign=j===0?-1:1;
      out.push({x:p[0]*(width-1)+dx/length*distance*sign,y:p[1]*(height-1)+dy/length*distance*sign,
        radius:r,sampleRadius:r+Math.abs(distance)+Math.SQRT2,owner:t.groupId});
    }
  }
  return out;
}
// Include all valid FAST maxEdge values and both integer rounding directions.
// Pillow thumbnail preserves aspect and uses floor/ceil for the shorter edge.
export function faceGuardCanvases(width:number,height:number):[number,number][]{
  const sizes=new Map<string,[number,number]>();
  const add=(w:number,h:number)=>sizes.set(w+","+h,[w,h]);add(width,height);
  for(let edge=64;edge<=Math.min(1600,Math.max(width,height)-1);edge++){
    if(width>=height){const h=height*edge/width;add(edge,Math.max(1,Math.floor(h)));add(edge,Math.max(1,Math.ceil(h)));}
    else {const w=width*edge/height;add(Math.max(1,Math.floor(w)),edge);add(Math.max(1,Math.ceil(w)),edge);}
  }
  return [...sizes.values()];
}
// Broad phase: normalize with W/H (also valid for a one-pixel edge), union
// every original/FAST canvas, and only skip the exact pass for disjoint boxes.
// Geometry cache keys contain values, never mutable target/detection identity.
interface GuardBounds { left:number; right:number; top:number; bottom:number }
/** Validated detector + full mesh union. Detection boxes may omit forehead/chin
 * or a turned cheek. Compute once per check, outside the FAST-canvas loop;
 * both calibration and influence checks must protect the same known extent.
 * This conservative box is not segmentation or a guarantee for missed people.
 */
function faceGuardBounds(face:FaceCandidate):GuardBounds {
  const box={left:face.x,right:face.x+face.width,top:face.y,bottom:face.y+face.height};
  for(const [x,y] of face.mesh??[]){
    box.left=Math.min(box.left,x);box.right=Math.max(box.right,x);
    box.top=Math.min(box.top,y);box.bottom=Math.max(box.bottom,y);
  }
  return box;
}
interface GuardFace { owner:string; box:GuardBounds }
interface GuardCanvasPlan { width:number; height:number; sizes:ReadonlyArray<readonly [number,number]>; minWidth:number; minHeight:number }
const guardPlans=new Map<string,GuardCanvasPlan>();
const guardEnvelopes=new Map<string,GuardBounds>();
function guardCanvasPlan(width:number,height:number):GuardCanvasPlan {
  const key=width+","+height,cached=guardPlans.get(key);
  if(cached){guardPlans.delete(key);guardPlans.set(key,cached);return cached;}
  const sizes=faceGuardCanvases(width,height);
  const plan={width,height,sizes,minWidth:Math.min(...sizes.map(s=>s[0])),minHeight:Math.min(...sizes.map(s=>s[1]))};
  if(guardPlans.size>=4)guardPlans.delete(guardPlans.keys().next().value!);
  guardPlans.set(key,plan);return plan;
}
function guardEnvelope(target:GeometryTarget,plan:GuardCanvasPlan):GuardBounds {
  const key=JSON.stringify([plan.width,plan.height,target.feature,target.amount,target.anchors]);
  const cached=guardEnvelopes.get(key);
  if(cached){guardEnvelopes.delete(key);guardEnvelopes.set(key,cached);return cached;}
  const box={left:Infinity,right:-Infinity,top:Infinity,bottom:-Infinity};
  for(const [w,h] of plan.sizes)for(const p of faceInfluence(target,w,h)){
    box.left=Math.min(box.left,(p.x-p.sampleRadius)/w);box.right=Math.max(box.right,(p.x+p.sampleRadius)/w);
    box.top=Math.min(box.top,(p.y-p.sampleRadius)/h);box.bottom=Math.max(box.bottom,(p.y+p.sampleRadius)/h);
  }
  // Bound memory during slider edits and across documents; eviction only recomputes.
  if(guardEnvelopes.size>=256)guardEnvelopes.delete(guardEnvelopes.keys().next().value!);
  guardEnvelopes.set(key,box);return box;
}
function guardBoundsOverlap(a:GuardBounds,b:GuardBounds):boolean {
  // Outward tolerance makes numerical/tangent uncertainty take the exact path.
  const epsilon=1e-10;
  return !(a.right+epsilon<b.left||b.right+epsilon<a.left||a.bottom+epsilon<b.top||b.bottom+epsilon<a.top);
}
function separatedFaceEnvelopes(active:GeometryTarget[],faces:GuardFace[],plan:GuardCanvasPlan):boolean {
  const envelopes=active.map(target=>({owner:target.groupId,box:guardEnvelope(target,plan)}));
  const neighbors=faces.map(face=>({owner:face.owner,box:{
    // Union of the detector/mesh pixel extent divided by W/H at every canvas.
    left:face.box.left*(1-1/plan.minWidth),right:face.box.right,
    top:face.box.top*(1-1/plan.minHeight),bottom:face.box.bottom,
  }}));
  for(const a of envelopes)for(const b of neighbors)if(a.owner!==b.owner&&guardBoundsOverlap(a.box,b.box))return false;
  for(let i=0;i<envelopes.length;i++)for(let j=i+1;j<envelopes.length;j++){
    const a=envelopes[i]!,b=envelopes[j]!;
    if(a.owner!==b.owner&&guardBoundsOverlap(a.box,b.box))return false;
  }
  return true;
}
export function automaticFaceGuardError(targets:GeometryTarget[],manual:ManualControlPoint[],detection:FaceDetection|null,
  source:{sourceSha256:string;width:number;height:number}):string {
  if(!detection||faceDetectionError(detection,source))return "邻脸保护缺少当前原图的有效定位，请重新定位五官；本次未修改草稿。";
  if(detection.truncated||detection.skippedFaces)return "部分已检出人脸缺少完整范围，无法确认邻脸安全；本次未修改草稿，可归零或停用目标。";
  const active=targets.filter(t=>t.enabled&&t.amount!==0);
  if(manual.some(p=>p.enabled&&p.strength!==0&&(p.dx!==0||p.dy!==0))||active.some(t=>!FEATURE_INFO[t.feature].mesh.length))
    return "已有手动液化或身体形变，无法按原图定位确认邻脸安全；请先归零或停用这些形变。本次未修改草稿。";
  const owners=new Set(detection.faces.map(f=>"face-shape-"+f.id));
  if(active.some(t=>!owners.has(t.groupId)))return "目标与当前人物定位不匹配；本次未修改草稿，请移除该目标并重新定位。";
  const neighbors=detection.faces.map(face=>({owner:"face-shape-"+face.id,box:faceGuardBounds(face)}));
  const plan=guardCanvasPlan(source.width,source.height);
  if(separatedFaceEnvelopes(active,neighbors,plan))return "";
  for(const [w,h] of plan.sizes){
    const points=active.flatMap(t=>faceInfluence(t,w,h));
    for(const p of points)for(const f of neighbors){
      if(p.owner===f.owner)continue;
      // Cover both pixel-center and edge-normalized detector/mesh conventions.
      const l=f.box.left*(w-1),r=Math.min(w-1,f.box.right*w),top=f.box.top*(h-1),bottom=Math.min(h-1,f.box.bottom*h);
      const dx=Math.max(l-p.x,0,p.x-r),dy=Math.max(top-p.y,0,p.y-bottom);
      if(Math.hypot(dx,dy)<=p.sampleRadius)return "此次形变的影响或采样范围可能触及其他已检出人物的脸部，已拒绝且草稿未变。可降低强度、归零或选择另一人物；低强度仍需通过范围检查。此保护不覆盖身体遮挡或漏检人物。";
    }
    // Different owners' footprints must remain disjoint: later remaps must not
    // sample pixels already displaced by another person's automatic targets.
    for(let i=0;i<points.length;i++)for(let j=i+1;j<points.length;j++){
      const a=points[i]!,b=points[j]!;
      if(a.owner!==b.owner&&Math.hypot(a.x-b.x,a.y-b.y)<=a.sampleRadius+b.sampleRadius)
        return "两个人物的形变影响范围可能叠加，已拒绝且草稿未变。可降低强度、归零或选择另一人物；不保证身体遮挡或漏检人物安全。";
    }
  }
  return "";
}

/** Calibration changes location even at zero strength. Keep it with the same detected
 * person; the nonzero influence/sampling guard below remains a separate check.
 * The union includes mesh extrema because a detector box can omit forehead/chin.
 * This is conservative geometry, not segmentation or protection for missed faces.
 */
export function faceAnchorOwnershipError(target:GeometryTarget,detection:FaceDetection|null,
  source:{sourceSha256:string;width:number;height:number}):string {
  if(!detection||faceDetectionError(detection,source))return "五官校准缺少当前原图的有效定位，请重新定位；草稿未变。";
  if(detection.truncated||detection.skippedFaces)return "部分人物缺少完整定位，暂不能确认锚点归属；草稿未变。请重新定位或使用手动液化。";
  const owner=detection.faces.find(face=>"face-shape-"+face.id===target.groupId);
  if(!owner?.mesh||!FEATURE_INFO[target.feature].mesh.length)return "无法确认锚点对应的当前人物；草稿未变，请移除旧目标后重新定位五官。";
  const inside=(p:[number,number],b:GuardBounds)=>p[0]>=b.left-1e-10&&p[0]<=b.right+1e-10&&p[1]>=b.top-1e-10&&p[1]<=b.bottom+1e-10;
  const neighbors=detection.faces.filter(face=>face.id!==owner.id).map(faceGuardBounds);
  if(target.anchors.some(p=>neighbors.some(b=>inside(p,b))))return "锚点进入了其他人物的脸部范围，无法确认归属；已拒绝校准，草稿未变。请选择对应人物的目标。";
  const box=faceGuardBounds(owner);
  if(target.anchors.some(p=>!inside(p,box)))return "锚点已离开当前人物的脸部定位范围；已拒绝校准，草稿未变。大范围调整请使用手动液化。";
  return "";
}
