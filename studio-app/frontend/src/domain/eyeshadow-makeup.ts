import type { FaceCandidate, LocalAdjustment, LocalTint, PolygonMask } from "../api/types";
import { FACE_CONTOURS } from "./face-landmarks";
import { landmarkPolygon, polygonsOverlap, validatedLandmarkPolygon } from "./landmark-polygon";
type Point = [number, number];
export const EYESHADOW_COLORS = [
  { color: "#9A7B70", label: "奶茶" },
  { color: "#AE777C", label: "玫瑰" },
  { color: "#807086", label: "烟紫" },
] as const;
// Upper eye and lower brow paths are derived from the already bundled topology.
// They describe geometry, not a semantic eyelid mask or an eye-open classifier.
export const EYELID_ARCS = [
  { eye: [33,246,161,160,159,158,157,173,133], brow: [46,53,52,65,55] },
  { eye: [263,466,388,387,386,385,384,398,362], brow: [276,283,282,295,285] },
] as const;
export type EyeshadowLayer = LocalTint & { id: `auto-eyeshadow-face-${number}-${"left" | "right"}` };
export const isEyeshadowLayer = (layer: LocalAdjustment): layer is EyeshadowLayer =>
  layer.kind === "LOCAL_TINT" && /^auto-eyeshadow-face-[1-9]\d*-(left|right)$/.test(layer.id);
export const eyeshadowLayerLabel = (id: string) => `人脸 ${id.match(/face-(\d+)/)?.[1] ?? ""} · 画面${id.endsWith("left") ? "左" : "右"}眼影`;
function samplePath(points: Point[], t: number): Point {
  const lengths = points.slice(1).map((p,i) => Math.hypot(p[0]-points[i]![0],p[1]-points[i]![1]));
  let remaining=t*lengths.reduce((sum,n)=>sum+n,0);
  for(let i=0;i<lengths.length;i++) {
    const length=lengths[i]!;
    if (remaining<=length || i===lengths.length-1) {
      const u=length>0 ? Math.max(0,Math.min(1,remaining/length)) : 0;
      return [points[i]![0]+u*(points[i+1]![0]-points[i]![0]),points[i]![1]+u*(points[i+1]![1]-points[i]![1])];
    }
    remaining-=length;
  }
  throw new Error("眼睑定位退化，请改用手动选区。");
}
export function eyeshadowMasks(face: FaceCandidate): [PolygonMask, PolygonMask] {
  const protectedMasks=[FACE_CONTOURS.eyeLeft,FACE_CONTOURS.eyeRight,FACE_CONTOURS.browLeft,FACE_CONTOURS.browRight]
    .map(ids=>landmarkPolygon(face,ids,"眼睑与眉部"));
  const masks=EYELID_ARCS.map(arc=>{
    const eye=arc.eye.map(i=>face.mesh![i]!), brow=arc.brow.map(i=>face.mesh![i]!);
    const lower:Point[]=[],upper:Point[]=[];
    eye.forEach((e,i)=>{
      const t=i/(eye.length-1),b=samplePath(brow,t);
      const blend=(u:number):Point=>[e[0]+u*(b[0]-e[0]),e[1]+u*(b[1]-e[1])];
      lower.push(blend(.14));
      if(i>0&&i<eye.length-1) upper.push(blend(.14+.44*Math.sin(Math.PI*t)));
    });
    const mask=validatedLandmarkPolygon([...lower,...upper.reverse()],"眼影");
    if(protectedMasks.some(protectedMask=>polygonsOverlap(mask,protectedMask)))
      throw new Error("眼睑范围与眼睛或眉部重叠，请改用手动选区。");
    return mask;
  });
  if(polygonsOverlap(masks[0]!,masks[1]!)) throw new Error("左右眼影范围重叠，请改用手动选区。");
  const centerX=(m:PolygonMask)=>m.points.reduce((sum,p)=>sum+p[0],0)/m.points.length;
  return masks.sort((a,b)=>centerX(a)-centerX(b)) as [PolygonMask,PolygonMask];
}
export function eyeshadowLayers(face: FaceCandidate,color: string,amount: number): LocalTint[] {
  if(!/^face-[1-9]\d*$/.test(face.id)) throw new Error("人脸标识无效，请重新定位。");
  return eyeshadowMasks(face).map((mask,index)=>({
    id:`auto-eyeshadow-${face.id}-${index===0 ? "left" : "right"}`,kind:"LOCAL_TINT",version:1,enabled:true,
    mask,params:{color:color.toUpperCase(),amount,preserveLuminance:true},
  }));
}
