import type { FaceCandidate, FaceDetectionJob } from "../src/api/types";
import { FACE_CONTOURS } from "../src/domain/face-landmarks";
import { lipFace, lipJob } from "./lip-makeup.fixture";
export function browFace(index = 0): FaceCandidate {
  const face=lipFace(index), cx=face.x+face.width/2, cy=face.y+face.height*.3;
  for (const [side,ids] of [FACE_CONTOURS.browLeft,FACE_CONTOURS.browRight].entries()) {
    const bx=cx+face.width*(side===0?-.24:.24);
    ids.forEach((id,i)=>{
      const t=(i<5?i:9-i)/4, x=bx+(t*2-1)*face.width*.17;
      face.mesh![id]=[x,cy-face.height*.07*Math.sin(t*Math.PI)+(i<5?-.015:.03)*face.height];
    });
  }
  return face;
}
export function browJob(faces = [browFace()]): FaceDetectionJob {
  const job=lipJob(faces); job.jobId="fine-brows"; return job;
}
