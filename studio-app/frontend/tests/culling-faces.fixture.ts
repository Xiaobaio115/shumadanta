import type { FaceDetection, FaceDetectionJob } from "../src/api/types";
import { FACE_MODEL_SHA256 } from "../src/domain/face-detection";
import { LANDMARK_MODEL_SHA256 } from "../src/domain/face-landmarks";
import { cullingRun } from "./culling.fixture";
export function faceReviewItem(id = "p1") {
  const item = cullingRun([id]).items[0]!;
  item.analysis!.width = 1000;
  item.analysis!.height = 800;
  return item;
}
export function faceReviewDetection(ratio = 0.3): FaceDetection {
  const mesh: [number, number][] = Array.from({ length: 478 }, () => [
    0.5, 0.5,
  ]);
  const point = (id: number, x: number, y: number) => {
    mesh[id] = [x / 1000, y / 800];
  };
  for (const [cx, ids] of [
    [400, [33, 133, 160, 144, 158, 153]],
    [600, [362, 263, 385, 380, 387, 373]],
  ] as const) {
    point(ids[0], cx - 25, 350);
    point(ids[1], cx + 25, 350);
    point(ids[2], cx - 10, 350 - ratio * 25);
    point(ids[3], cx - 10, 350 + ratio * 25);
    point(ids[4], cx + 10, 350 - ratio * 25);
    point(ids[5], cx + 10, 350 + ratio * 25);
  }
  point(1, 500, 410);
  point(61, 460, 470);
  point(291, 540, 470);
  point(13, 500, 465);
  point(14, 500, 475);
  return {
    version: "mediapipe-landmarks-v1",
    sourceSha256: "0".repeat(64),
    modelSha256: LANDMARK_MODEL_SHA256,
    detectorModelSha256: FACE_MODEL_SHA256,
    width: 1000,
    height: 800,
    detectorWidth: 1000,
    detectorHeight: 800,
    truncated: false,
    skippedFaces: 0,
    faces: [
      {
        id: "face-1",
        x: 0.3,
        y: 0.25,
        width: 0.4,
        height: 0.5,
        confidence: 0.99,
        landmarks: [
          [0.4, 0.4375],
          [0.6, 0.4375],
          [0.5, 0.5125],
          [0.46, 0.5875],
          [0.54, 0.5875],
        ],
        mesh,
      },
    ],
  };
}
export function reviewJob(
  state: FaceDetectionJob["state"] = "SUCCEEDED",
  photoId = "p1",
): FaceDetectionJob {
  return {
    jobId: "fine-1",
    photoId,
    state,
    progress: state === "SUCCEEDED" ? 1 : 0.2,
    errorCode: null,
    detection: state === "SUCCEEDED" ? faceReviewDetection() : null,
  };
}
