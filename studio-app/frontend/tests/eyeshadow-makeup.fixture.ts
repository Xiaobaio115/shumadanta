import type { FaceCandidate, FaceDetectionJob } from "../src/api/types";
import { FACE_CONTOURS } from "../src/domain/face-landmarks";
import { browFace, browJob } from "./brow-makeup.fixture";
export function eyeshadowFace(index = 0): FaceCandidate {
  const face = browFace(index), cx = face.x + face.width / 2;
  for (const [side, ids] of [FACE_CONTOURS.eyeLeft, FACE_CONTOURS.eyeRight].entries()) {
    const ex = cx + face.width * (side === 0 ? -.24 : .24);
    ids.forEach((id, i) => {
      const t = i * Math.PI / 8;
      face.mesh![id] = [ex - Math.cos(t) * face.width * .15, face.y + face.height * (.42 + .045 * Math.sin(t))];
    });
  }
  return face;
}
export function eyeshadowJob(faces = [eyeshadowFace()]): FaceDetectionJob {
  const job = browJob(faces); job.jobId = "fine-eyeshadow"; return job;
}
