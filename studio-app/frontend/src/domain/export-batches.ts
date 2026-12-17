import type { ExportBatch, Job } from "../api/types";

export function summarizeBatch(
  batch: ExportBatch,
  jobs: Record<string, Job> = {},
) {
  let succeeded = 0,
    failed = 0,
    cancelled = 0,
    progress = 0,
    downloadable = 0;
  for (const item of batch.items) {
    if (item.state === "SUCCEEDED") {
      succeeded++;
      if (item.artifacts.some((artifact) => artifact.role === "EXPORT"))
        downloadable++;
    } else if (item.state === "FAILED") failed++;
    else if (item.state === "CANCELLED") cancelled++;
    if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(item.state)) progress++;
    else {
      const value = jobs[item.jobId]?.progress;
      if (Number.isFinite(value))
        progress += Math.max(0, Math.min(0.99, value!));
    }
  }
  const total = batch.items.length,
    finished = succeeded + failed + cancelled;
  return {
    total,
    succeeded,
    failed,
    cancelled,
    finished,
    processing: total - finished,
    percent: total
      ? Math.min(
          finished === total ? 100 : 99,
          Math.round((progress / total) * 100),
        )
      : 0,
    downloadable,
    canDownload: total > 0 && finished === total && downloadable > 0,
  };
}
const reasons: Record<string, string> = {
  CLARITY_PROTECTED_UNAVAILABLE: "保护细节的处理服务尚未就绪。请检查本机处理服务，或关闭保护细节后重试。",
  SYSTEM_FONT_UNAVAILABLE: "系统字体（微软雅黑）缺失或无法读取，请关闭文字图层，或修复系统字体后重试。",
  SUPER_RESOLUTION_TOO_LARGE: "2×超分后的像素超过本机预算。请先裁剪照片或关闭2×后重新导出。",
  SUPER_RESOLUTION_UNAVAILABLE: "2×模型尚未就绪，请检查本机处理服务；未改用普通缩放。",
  SUPER_RESOLUTION_MODEL_INVALID: "2×模型校验失败，请恢复随软件提供的模型。",
  SUPER_RESOLUTION_FAILED: "2×模型推理失败，可重试或关闭2×后重新导出。",
  JOB_TIMEOUT: "处理超时，请重试。",
  MEMORY_BUDGET_EXCEEDED:
    "图像处理所需内存不足，请关闭其他占用内存的应用后重试。",
  IMAGE_PROCESSING_FAILED: "图像处理失败，请检查原图后重试。",
  CHILD_PROCESS_FAILED: "图像处理进程中断，请重试。",
  CHILD_START_FAILED: "图像引擎未能启动，请检查引擎后重试。",
  UNSUPPORTED_RECIPE_VERSION: "当前图像引擎不支持此编辑版本。",
  UNSUPPORTED_MULTI_IMAGE: "此文件包含多个照片视角，暂不支持；请导出需要的单张照片再导入。",
  UNSUPPORTED_IMAGE_FORMAT: "暂不支持此照片格式，请转为 JPEG/PNG 后重新导入。",
  UNSUPPORTED_FORMAT: "当前图像引擎不支持此图片格式。",
  SOURCE_NOT_FOUND: "原始照片不可用，请检查文件。",
  LEASE_EXPIRED: "图像引擎连接中断，请重试。",
};
export function jobFailureReason(job: Job | undefined) {
  if (!job) return "失败详情尚未加载，可点击「刷新状态」重试。";
  // Do not expose raw worker details, paths or stack traces in the task UI.
  return (
    reasons[job.errorCode ?? ""] ??
    (job.errorCode
      ? `处理失败（${job.errorCode}），可重试此照片。`
      : "处理失败，服务未提供具体原因。请重试。")
  );
}
export function batchDownloadError(cause: unknown) {
  const code = (cause as { code?: string } | null)?.code;
  if (code === "BATCH_NOT_READY")
    return "此批次还有照片在处理中，全部结束后才能下载 ZIP。";
  if (code === "NO_SUCCESSFUL_EXPORTS")
    return "此批次没有可下载的成功照片，请先重试失败或已取消的项目。";
  return cause instanceof Error ? cause.message : "ZIP 下载失败，请重试。";
}
