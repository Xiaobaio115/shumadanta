import { onScopeDispose, ref } from "vue";
import { faceLandmarksApi } from "../api/face-detection";
import { request } from "../api/client";
import type { CullingItem } from "../api/culling";
import type { Capabilities, FaceDetectionJob } from "../api/types";
import { reviewFaces, type FaceReview } from "../domain/culling-faces";
export interface CullingFaceState {
  status: "loading" | "ready" | "error" | "stopped";
  refreshRequired?: boolean;
  source: string;
  progress: number;
  faces: FaceReview[];
  message: string;
  skipped: number;
  truncated: boolean;
}
const signature = (item: CullingItem) =>
  item.analysis
    ? [
        item.analysis.sourceSha256,
        item.analysis.width,
        item.analysis.height,
      ].join(":")
    : "";
const active = new Set(["QUEUED", "RUNNING", "RETRY_WAIT", "CANCEL_REQUESTED"]);
export function useCullingFaces() {
  const states = ref<Record<string, CullingFaceState>>({}),
    busyId = ref("");
  let generation = 0,
    alive = true,
    controller: AbortController | undefined;
  function state(item: CullingItem) {
    const value = states.value[item.photoId];
    return value?.source === signature(item) ? value : undefined;
  }
  function stop() {
    generation++;
    controller?.abort();
    controller = undefined;
    const current = states.value[busyId.value];
    if (current?.status === "loading") {
      current.status = "stopped";
      current.message =
        "已停止等待；共享的本机定位任务仍可继续，稍后可再次读取。";
    }
    busyId.value = "";
  }
  onScopeDispose(() => {
    alive = false;
    stop();
  });
  async function inspect(item: CullingItem) {
    if (
      !alive ||
      busyId.value ||
      !item.analysis
    )
      return;
    const retryFailed = state(item)?.refreshRequired === true || state(item)?.status === "ready";
    const token = ++generation,
      id = item.photoId,
      source = { ...item.analysis },
      sourceKey = signature(item);
    controller = new AbortController();
    const signal = controller.signal;
    busyId.value = id;
    states.value[id] = {
      status: "loading",
      // Keep an explicit recheck pending until creation is acknowledged.
      refreshRequired: retryFailed,
      source: sourceKey,
      progress: 0,
      faces: [],
      message: "正在检查本机定位…",
      skipped: 0,
      truncated: false,
    };
    const current = () => alive && token === generation;
    const bounded = () => AbortSignal.any([signal, AbortSignal.timeout(30000)]);
    try {
      let job = await faceLandmarksApi.latest(id, bounded());
      if (!current()) return;
      if (
        retryFailed ||
        !job ||
        (!active.has(job.state) && job.state !== "SUCCEEDED")
      ) {
        const caps = await request<Capabilities>("/system/capabilities", {
          signal: bounded(),
        });
        if (!current()) return;
        const tool = caps.tools.find((t) => t.toolId === "FACE_LANDMARKS");
        if (tool?.availability !== "READY")
          throw new Error(
            tool?.reason || "精细人脸定位暂不可用，请检查本机模型与处理服务。",
          );
        job = await faceLandmarksApi.create(id, bounded());
        if (!current()) return;
        states.value[id]!.refreshRequired = false;
      }
      const deadline = Date.now() + 300000;
      while (current() && active.has(job.state)) {
        if (job.photoId !== id) throw new Error("定位任务与当前照片不一致。");
        states.value[id]!.progress = job.progress;
        states.value[id]!.message = "正在本机检查人脸…";
        if (Date.now() > deadline)
          throw new Error(
            "等待定位超时，请稍后重试读取；原图和选片决定保持不变。",
          );
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, 600);
          signal.addEventListener("abort", done, { once: true });
        });
        if (!current()) return;
        job = await faceLandmarksApi.get(id, job.jobId, bounded());
      }
      if (!current()) return;
      accept(job);
      function accept(result: FaceDetectionJob) {
        if (result.photoId !== id)
          throw new Error("定位任务与当前照片不一致。");
        if (result.state !== "SUCCEEDED" || !result.detection)
          throw new Error(
            "人脸检查未完成" +
              (result.errorCode ? "（" + result.errorCode + "）" : "") +
              "，可重试。",
          );
        let faces: FaceReview[];
        try {
          faces = reviewFaces(result.detection, source);
        } catch (error) {
          states.value[id]!.refreshRequired = true;
          throw error;
        }
        states.value[id] = {
          status: "ready",
          source: sourceKey,
          progress: 1,
          faces,
          message: faces.length
            ? "检查完成，请结合原图复核。"
            : "未定位到可检查的人脸；这不表示照片质量差。",
          skipped: result.detection.skippedFaces ?? 0,
          truncated: result.detection.truncated,
        };
      }
    } catch (error) {
      if (current()) {
        states.value[id]!.status = "error";
        states.value[id]!.message =
          error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (current()) {
        busyId.value = "";
        controller = undefined;
      }
    }
  }
  return { state, inspect, stop, busyId };
}
