import type { FaceCandidate, FaceDetectionJob } from "../src/api/types";
import { LIP_ARCS } from "../src/domain/lip-makeup";
import { LANDMARK_MODEL_SHA256 } from "../src/domain/face-landmarks";
import { FACE_MODEL_SHA256 } from "../src/domain/face-detection";
import { detection, sourceSha256 } from "./face-detection.fixture";
export function lipFace(index = 0, closed = false): FaceCandidate {
  const face = detection().faces[index % 2]!;
  const cx=face.x+face.width/2, cy=face.y+face.height*.7;
  const mesh: [number,number][] = Array.from({ length:478 },()=>[cx,cy]);
  for (const [key,ids] of Object.entries(LIP_ARCS)) {
    const inner=key.endsWith("Inner"), upper=key.startsWith("upper");
    const rx=face.width*(inner?.22:.27), ry=face.height*(inner?(closed?0:.035):.08)*(upper?-1:1);
    ids.forEach((id,i)=>{ const t=i/(ids.length-1); mesh[id]=[cx+(t*2-1)*rx,cy+ry*Math.sin(t*Math.PI)]; });
  }
  return { ...face, id: `face-${index+1}`, mesh };
}
export function lipJob(faces = [lipFace()]): FaceDetectionJob {
  return { jobId:"fine-lips", photoId:"p1", state:"SUCCEEDED", progress:1, errorCode:null,
    detection:{ version:"mediapipe-landmarks-v1", sourceSha256, modelSha256:LANDMARK_MODEL_SHA256,
      detectorModelSha256:FACE_MODEL_SHA256, width:342, height:512, detectorWidth:342, detectorHeight:512,
      truncated:false, skippedFaces:0, faces } };
}
