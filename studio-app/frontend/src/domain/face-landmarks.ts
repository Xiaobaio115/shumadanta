import type { FaceCandidate, ProtectedFeature, ProtectedRadialMask } from "../api/types";
export const LANDMARK_MODEL_SHA256 = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff";
// MediaPipe FaceLandmarker topology. Source and model license are recorded in worker/models.
export const FACE_CONTOURS = {
  oval: [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109],
  eyeLeft: [33,7,163,144,145,153,154,155,133,173,157,158,159,160,161,246],
  eyeRight: [263,249,390,373,374,380,381,382,362,398,384,385,386,387,388,466],
  browLeft: [70,63,105,66,107,55,65,52,53,46],
  browRight: [300,293,334,296,336,285,295,282,283,276],
  lips: [61,146,91,181,84,17,314,405,321,375,291,409,270,269,267,0,37,39,40,185],
} as const;
type Point = readonly [number, number];
export function meshContours(face: FaceCandidate): string[] {
  if (!face.mesh || face.mesh.length !== 478) return [];
  const close=(ids:readonly number[])=>[...ids,ids[0]!];
  const paths=[close(FACE_CONTOURS.oval),close(FACE_CONTOURS.eyeLeft),close(FACE_CONTOURS.eyeRight),
    FACE_CONTOURS.browLeft.slice(0,5),FACE_CONTOURS.browLeft.slice(5),FACE_CONTOURS.browRight.slice(0,5),FACE_CONTOURS.browRight.slice(5),close(FACE_CONTOURS.lips)];
  return paths.map(indices => indices.map(i => face.mesh![i]!.join(",")).join(" "));
}
function featureEllipse(points: Point[], id: ProtectedFeature["id"]): ProtectedFeature {
  const mean = points.reduce((a,p) => [a[0]!+p[0]/points.length, a[1]!+p[1]/points.length], [0,0]);
  let xx=0, xy=0, yy=0;
  for (const p of points) { const x=p[0]-mean[0]!, y=p[1]-mean[1]!; xx+=x*x; xy+=x*y; yy+=y*y; }
  const angle=.5*Math.atan2(2*xy,xx-yy), c=Math.cos(angle), s=Math.sin(angle);
  const u=points.map(p=>c*p[0]+s*p[1]), v=points.map(p=>-s*p[0]+c*p[1]);
  const u0=Math.min(...u),u1=Math.max(...u),v0=Math.min(...v),v1=Math.max(...v);
  // The renderer fully protects radius <= .65. Scale the projected ellipse to
  // include every contour point in that core, with 5% margin.
  const halfU=(u1-u0)/2, halfV=(v1-v0)/2;
  if (halfU<1e-6 || halfV<1e-6) throw new Error("五官轮廓退化，请改用手动保护选区。");
  const scale=Math.max(...u.map((a,i)=>Math.hypot((a-(u0+u1)/2)/halfU,(v[i]!-(v0+v1)/2)/halfV)))*1.05/.65;
  const rx=halfU*scale, ry=halfV*scale;
  const x=c*(u0+u1)/2-s*(v0+v1)/2, y=s*(u0+u1)/2+c*(v0+v1)/2;
  if (![x,y,rx,ry].every(Number.isFinite) || x<0 || x>1 || y<0 || y>1 || rx<.01 || ry<.01 || rx>1 || ry>1)
    throw new Error("五官轮廓退化或范围异常，请改用手动保护选区。");
  return {id,x,y,rx,ry,angle:angle*180/Math.PI,enabled:true};
}
export function landmarkFaceMask(face: FaceCandidate): ProtectedRadialMask {
  const mesh=face.mesh;
  if (!mesh || mesh.length!==478 || mesh.some(p=>p.length!==2 || p.some(v=>!Number.isFinite(v)||v<0||v>1)))
    throw new Error("精细人脸点无效，请重新定位。");
  const oval=FACE_CONTOURS.oval.map(i=>mesh[i]!);
  const x1=Math.min(...oval.map(p=>p[0])), x2=Math.max(...oval.map(p=>p[0]));
  const y1=Math.min(...oval.map(p=>p[1])), y2=Math.max(...oval.map(p=>p[1]));
  if(x2-x1<.01 || y2-y1<.01) throw new Error("人脸过小或轮廓退化，无法创建可靠的保护范围。");
  const relative=(indices:readonly number[]):Point[]=>indices.map(i=>[(mesh[i]![0]-x1)/(x2-x1),(mesh[i]![1]-y1)/(y2-y1)]);
  const eyes=[featureEllipse(relative([...FACE_CONTOURS.eyeLeft,...FACE_CONTOURS.browLeft]),"eye-1"), featureEllipse(relative([...FACE_CONTOURS.eyeRight,...FACE_CONTOURS.browRight]),"eye-2")].sort((a,b)=>a.x-b.x);
  eyes[0]!.id="eye-1"; eyes[1]!.id="eye-2";
  const mouth=featureEllipse(relative(FACE_CONTOURS.lips),"mouth");
  return {kind:"PROTECTED_RADIAL",version:1,x1,y1,x2,y2,feather:.5,inverted:false,protection:1,features:[...eyes,mouth]};
}
