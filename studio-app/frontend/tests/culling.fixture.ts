import type { CullingAnalysis, CullingRun } from "../src/api/culling";
export function analysis(score = 78): CullingAnalysis {
  return {
    version: "cpu-cull-v1",
    sourceSha256: "0".repeat(64),
    sourcePixelHash: "1".repeat(64),
    width: 342,
    height: 512,
    sampleWidth: 342,
    sampleHeight: 512,
    dHash: "0".repeat(16),
    histogram: Array(48).fill(1 / 48),
    meanLuma: 0.45,
    lumaStd: 0.15,
    darkFraction: 0.025,
    brightFraction: 0.01,
    sharpness: score,
    score,
    flags: [],
  };
}
export function cullingRun(ids = ["p1", "p2"]): CullingRun {
  return {
    id: "cull-1",
    projectId: "project",
    algorithmVersion: "cpu-cull-v1",
    state: "SUCCEEDED",
    total: ids.length,
    completed: ids.length,
    failed: 0,
    cancelled: 0,
    version: 0,
    createdAt: "2026-11-25T08:00:00Z",
    items: ids.map((photoId, index) => ({
      photoId,
      displayName: photoId === "p1" ? "人像练习.png" : "光影练习.png",
      thumbnailArtifactId: "thumb-" + photoId,
      previewQuality: "EXACT",
      previewArtifactId: "proxy-" + photoId,
      jobId: "analyze-" + photoId,
      jobState: "SUCCEEDED",
      progress: 1,
      stage: "complete",
      errorCode: null,
      decision: "UNREVIEWED",
      analysis: analysis(78 - index * 10),
    })),
    groups: [
      {
        id: "exact-pair",
        kind: "EXACT",
        photoIds: ids,
        recommendedPhotoId: ids[0] ?? null,
      },
    ],
  };
}
