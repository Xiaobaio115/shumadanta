import { request } from "./client";
import type { JobState } from "./types";

export type CullingDecision = "UNREVIEWED" | "KEEP" | "SKIP";
export type CullingState =
  | "RUNNING"
  | "SUCCEEDED"
  | "PARTIAL"
  | "FAILED"
  | "CANCELLED";
export interface CullingAnalysis {
  version: "cpu-cull-v1";
  sourceSha256: string;
  sourcePixelHash: string;
  width: number;
  height: number;
  sampleWidth: number;
  sampleHeight: number;
  dHash: string;
  histogram: number[];
  meanLuma: number;
  lumaStd: number;
  darkFraction: number;
  brightFraction: number;
  sharpness: number;
  score: number;
  flags: string[];
}
export interface CullingItem {
  photoId: string;
  displayName: string;
  thumbnailArtifactId: string | null;
  previewArtifactId: string | null;
  jobId: string;
  jobState: JobState;
  progress: number;
  stage: string;
  errorCode: string | null;
  decision: CullingDecision;
  analysis: CullingAnalysis | null;
}
export interface CullingGroup {
  id: string;
  kind: "EXACT" | "SIMILAR" | "SINGLE";
  photoIds: string[];
  recommendedPhotoId: string | null;
}
export interface CullingRunSummary {
  id: string;
  projectId: string;
  algorithmVersion: "cpu-cull-v1";
  state: CullingState;
  total: number;
  completed: number;
  failed: number;
  cancelled: number;
  createdAt: string;
  version: number;
}
export interface CullingRun extends CullingRunSummary {
  items: CullingItem[];
  groups: CullingGroup[];
}
export interface DecisionChange {
  photoId: string;
  decision: CullingDecision;
}
export const cullingApi = {
  list: (projectId: string) =>
    request<{ items: CullingRunSummary[] }>(
      "/projects/" + encodeURIComponent(projectId) + "/culling-runs",
    ),
  get: (id: string) =>
    request<CullingRun>("/culling-runs/" + encodeURIComponent(id)),
  create: (projectId: string, photoIds: string[], key: string) =>
    request<CullingRun>(
      "/projects/" + encodeURIComponent(projectId) + "/culling-runs",
      {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify({ photoIds }),
      },
    ),
  decide: (id: string, expectedVersion: number, items: DecisionChange[]) =>
    request<CullingRun>(
      "/culling-runs/" + encodeURIComponent(id) + "/decisions",
      {
        method: "PATCH",
        body: JSON.stringify({ expectedVersion, items }),
      },
    ),
};
