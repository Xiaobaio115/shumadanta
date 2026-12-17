import type { FaceDetection, FaceDetectionJob, Photo, Revision } from "../src/api/types";
import { defaultRecipe } from "../src/domain/recipe";
import { FACE_MODEL_SHA256 } from "../src/domain/face-detection";
export const sourceSha256 = "0".repeat(64);
export function detection(): FaceDetection {
  return { version: "yunet-face-v1", sourceSha256, modelSha256: FACE_MODEL_SHA256, width: 342, height: 512, detectorWidth: 342, detectorHeight: 512, truncated: false,
    faces: [
      { id: "face-1", x: .16, y: .14, width: .24, height: .25, confidence: .98, landmarks: [[.2,.2],[.3,.2],[.25,.25],[.21,.3],[.29,.3]] },
      { id: "face-2", x: .56, y: .46, width: .22, height: .28, confidence: .91, landmarks: [[.6,.5],[.7,.5],[.65,.55],[.61,.6],[.69,.6]] },
    ],
  };
}
export function faceJob(state: FaceDetectionJob["state"] = "SUCCEEDED", photoId = "p1", jobId = "faces-1"): FaceDetectionJob {
  return { jobId, photoId, state, progress: state === "SUCCEEDED" ? 1 : .25, errorCode: state === "FAILED" ? "MODEL_MISSING" : null, detection: state === "SUCCEEDED" ? detection() : null };
}
export function photoFixture(id = "p1"): { photo: Photo; revision: Revision } {
  const recipe = defaultRecipe(); recipe.source = { photoId: id, originalSha256: sourceSha256, orientation: 1 };
  const revision: Revision = { id: id + "-r0", photoId: id, parentId: null, seq: 0, recipeVersion: 2, recipe, recipeHash: "", label: "原图", createdAt: "2026-11-26T00:00:00Z" };
  const photo: Photo = { id, photoId: id, projectId: "project", displayName: id + ".png", importState: "READY", format: "PNG", isRaw: false, width: 342, height: 512, orientation: 1, metadata: {}, currentRevisionId: revision.id, currentRevision: revision, version: 1, organization: { favorite: false, rating: 0, version: 0 }, thumbnailArtifactId: "thumb-" + id, previewArtifactId: "proxy-" + id, previewQuality: "EXACT", processingState: "READY", createdAt: revision.createdAt };
  return { photo, revision };
}
