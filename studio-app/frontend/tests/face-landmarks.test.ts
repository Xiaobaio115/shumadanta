import { describe, expect, it } from "vitest";
import { faceDetectionError, faceRetouchLayer, FACE_MODEL_SHA256 } from "../src/domain/face-detection";
import { FACE_CONTOURS, LANDMARK_MODEL_SHA256, landmarkFaceMask, meshContours } from "../src/domain/face-landmarks";
import { maskError } from "../src/domain/mask-validation";
import { detection, sourceSha256 } from "./face-detection.fixture";
import type { FaceDetection, FaceCandidate, ProtectedFeature } from "../src/api/types";
function candidate(): FaceCandidate {
 const face=detection().faces[0]!; const mesh:[number,number][]=Array.from({length:478},()=>[.4,.4]);
 const ellipse=(ids:readonly number[], x:number,y:number,rx:number,ry:number)=>ids.forEach((id,i)=>{const t=i/ids.length*2*Math.PI; mesh[id]=[x+rx*Math.cos(t),y+ry*Math.sin(t)];});
 ellipse(FACE_CONTOURS.oval,.4,.4,.15,.22);
 ellipse(FACE_CONTOURS.eyeLeft,.34,.34,.025,.012); ellipse(FACE_CONTOURS.browLeft,.34,.31,.025,.009);
 ellipse(FACE_CONTOURS.eyeRight,.46,.34,.025,.012); ellipse(FACE_CONTOURS.browRight,.46,.31,.025,.009);
 ellipse(FACE_CONTOURS.lips,.4,.49,.035,.014);
 return {...face,x:.25,y:.18,width:.3,height:.44,mesh};
}
function fine(): FaceDetection {return {...detection(),version:"mediapipe-landmarks-v1",modelSha256:LANDMARK_MODEL_SHA256,detectorModelSha256:FACE_MODEL_SHA256,skippedFaces:0,faces:[candidate()]};}
const source={sourceSha256,width:342,height:512};
function radius(f:ProtectedFeature,x:number,y:number) {const t=f.angle*Math.PI/180,c=Math.cos(t),s=Math.sin(t),dx=x-f.x,dy=y-f.y;return Math.hypot((c*dx+s*dy)/f.rx,(-s*dx+c*dy)/f.ry);}
describe("R11 genuine dense result validation and editable protection",()=>{
 it("accepts the new version independently and does not alter the five-point legacy recipe",()=>{
  expect(faceDetectionError(fine(),source)).toBe(""); expect(faceDetectionError(detection(),source)).toBe("");
  const layer=faceRetouchLayer(candidate());expect(maskError(layer.mask)).toBe("");expect(layer.mask.kind).toBe("PROTECTED_RADIAL");
  expect(meshContours(candidate())).toHaveLength(8); expect(meshContours(detection().faces[0]!)).toEqual([]);
 });
 it.each([{modelSha256:FACE_MODEL_SHA256},{detectorModelSha256:LANDMARK_MODEL_SHA256},{skippedFaces:true},{skippedFaces:-1},{skippedFaces:.5},{skippedFaces:20},{truncated:true},{future:true}])("rejects malformed metadata %j",patch=>expect(faceDetectionError({...fine(),...patch},source)).not.toBe(""));
 it.each([[],Array(477).fill([.1,.2]),Array(479).fill([.1,.2]),Array(478).fill([NaN,.2]),Array(478).fill([.1,1.01]),Array(478).fill([true,.2]),Array(478).fill([.1,.2,.3])])("rejects invalid dense arrays",mesh=>{const f=fine();Object.assign(f.faces[0]!,{mesh});expect(faceDetectionError(f,source)).not.toBe("");});
 it("rejects missing and unknown fields and cross-version payloads",()=>{
  const f=fine();delete f.faces[0]!.mesh;expect(faceDetectionError(f,source)).not.toBe("");
  const g=fine();delete g.skippedFaces;expect(faceDetectionError(g,source)).not.toBe("");
  expect(faceDetectionError({...fine(),version:"yunet-face-v1"},source)).not.toBe("");
  const legacy=detection();legacy.faces[0]!.mesh=candidate().mesh;expect(faceDetectionError(legacy,source)).not.toBe("");
 });
 it("accounts for rejected candidates even if every dense localization failed",()=>{
  expect(faceDetectionError({...fine(),faces:[],skippedFaces:20,truncated:true},source)).toBe("");
  expect(faceDetectionError({...fine(),faces:[],skippedFaces:0,truncated:false},source)).toBe("");
 });
 it("protects all eye/brow/lip contour points within the renderer's fully protected core",()=>{
  const face=candidate(),mask=landmarkFaceMask(face);
  const groups=[[...FACE_CONTOURS.eyeLeft,...FACE_CONTOURS.browLeft],[...FACE_CONTOURS.eyeRight,...FACE_CONTOURS.browRight],FACE_CONTOURS.lips];
  groups.forEach((indices,i)=>indices.forEach(id=>{const p=face.mesh![id]!;expect(radius(mask.features[i]!, (p[0]-mask.x1)/(mask.x2-mask.x1),(p[1]-mask.y1)/(mask.y2-mask.y1))).toBeLessThan(.65);}));
 });
 it("handles tilt and keeps screen-left IDs deterministic",()=>{
  const face=candidate();face.mesh=face.mesh!.map(([x,y])=>{const a=.3,dx=x-.4,dy=y-.4;return [.4+Math.cos(a)*dx-Math.sin(a)*dy,.4+Math.sin(a)*dx+Math.cos(a)*dy];});
  const mask=landmarkFaceMask(face);expect(maskError(mask)).toBe("");expect(mask.features[0]!.x).toBeLessThan(mask.features[1]!.x);
 });
 it("rejects degenerate contours rather than quietly generating a wrong mask",()=>{
  const face=candidate();face.mesh=Array.from({length:478},()=>[.4,.4]);expect(()=>landmarkFaceMask(face)).toThrow();
  const bad=candidate();bad.mesh![10]=[Infinity,.3];expect(()=>landmarkFaceMask(bad)).toThrow();
 });
});
