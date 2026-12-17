import { ApiError, request } from "./client";
import type { FaceDetectionJob } from "./types";
function detectionApi(route: string) {
  const endpoint = (photoId: string) =>
    "/photos/" + encodeURIComponent(photoId) + route;
  return {
    create: (photoId: string, signal?: AbortSignal) =>
      request<FaceDetectionJob>(endpoint(photoId), {
        method: "POST",
        body: "{}",
        signal,
      }),
    get: (photoId: string, jobId: string, signal?: AbortSignal) =>
      request<FaceDetectionJob>(
        endpoint(photoId) + "/" + encodeURIComponent(jobId),
        { signal },
      ),
    async latest(
      photoId: string,
      signal?: AbortSignal,
    ): Promise<FaceDetectionJob | null> {
      try {
        return await request<FaceDetectionJob | null>(endpoint(photoId), {
          signal,
        });
      } catch (error) {
        // Only the latest-record lookup may legitimately have no row.
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
  };
}
export const faceDetectionApi = detectionApi("/face-detections");
export const faceLandmarksApi = detectionApi("/face-landmarks");
