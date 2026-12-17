import { request } from "./client";
import type { ObjectSelectionHint, ObjectSelectionJob } from "./types";

export const OBJECT_SELECTION_VERSION = "grabcut-object-v2" as const;
export const OBJECT_HINT_VERSION = "grabcut-object-v3" as const;

export const OBJECT_FINE_HINT_VERSION = "grabcut-object-v4" as const;

const endpoint = (photoId: string) =>
  "/photos/" + encodeURIComponent(photoId) + "/object-selections";

export const objectSelectionApi = {
  create: (photoId: string, points: [number, number][], signal?: AbortSignal) =>
    request<ObjectSelectionJob>(endpoint(photoId), {
      method: "POST",
      body: JSON.stringify({ analysisVersion: OBJECT_SELECTION_VERSION, points }),
      signal,
    }),
  createHinted: (photoId: string, points: [number, number][], hints: ObjectSelectionHint[], signal?: AbortSignal) =>
    request<ObjectSelectionJob>(endpoint(photoId), {
      method: "POST",
      body: JSON.stringify({ analysisVersion: OBJECT_HINT_VERSION, points, hints }),
      signal,
    }),
  createFineHinted: (photoId: string, points: [number, number][], hints: ObjectSelectionHint[], signal?: AbortSignal) =>
    request<ObjectSelectionJob>(endpoint(photoId), {
      method: "POST",
      body: JSON.stringify({ analysisVersion: OBJECT_FINE_HINT_VERSION, points, hints }),
      signal,
    }),
  get: (photoId: string, jobId: string, signal?: AbortSignal) =>
    request<ObjectSelectionJob>(
      endpoint(photoId) + "/" + encodeURIComponent(jobId),
      { signal },
    ),
};
