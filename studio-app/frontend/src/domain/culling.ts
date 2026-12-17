import type { Photo } from "../api/types";
import type {
  CullingDecision,
  CullingGroup,
  CullingRun,
  CullingState,
  DecisionChange,
} from "../api/culling";

export const decisionLabels: Record<CullingDecision, string> = {
  KEEP: "保留",
  SKIP: "跳过",
  UNREVIEWED: "待定",
};
export const runLabels: Record<CullingState, string> = {
  RUNNING: "分析中",
  SUCCEEDED: "分析完成",
  PARTIAL: "部分完成",
  FAILED: "分析失败",
  CANCELLED: "已取消",
};
export const groupLabels: Record<CullingGroup["kind"], string> = {
  EXACT: "精确重复",
  SIMILAR: "相似照片",
  SINGLE: "独立照片",
};
export const flagLabels: Record<string, string> = {
  LOW_DETAIL: "低纹理 · 清晰度参考有限",
  LOW_SHARPNESS: "清晰度偏低",
  DARK: "整体偏暗",
  BRIGHT: "整体偏亮",
  CLIPPED_SHADOWS: "暗部截断",
  CLIPPED_HIGHLIGHTS: "高光截断",
  TRANSPARENCY: "含透明区域 · 白底统计",
};
export function scopeError(
  ids: string[],
  photos: Record<string, Photo>,
  projectId: string,
) {
  if (!ids.length) return "请选择 1–20 张已就绪照片。";
  if (ids.length > 20)
    return (
      "当前选择 " +
      ids.length +
      " 张，单次支持 1–20 张。请明确调整范围，不会自动截取。"
    );
  if (new Set(ids).size !== ids.length) return "范围包含重复照片，请重新选择。";
  if (
    ids.some(
      (id) =>
        !photos[id] ||
        photos[id]!.projectId !== projectId ||
        photos[id]!.importState !== "READY",
    )
  )
    return "范围中有未就绪或不可用照片，请移除后再分析。";
  return "";
}
export function recommendationChanges(run: CullingRun): DecisionChange[] {
  const recommended = new Set(
    run.groups.map((group) => group.recommendedPhotoId),
  );
  return run.items
    .filter(
      (item) => recommended.has(item.photoId) && item.decision === "UNREVIEWED",
    )
    .map((item) => ({ photoId: item.photoId, decision: "KEEP" }));
}
export function keptPhotoIds(run: CullingRun) {
  return run.items
    .filter((item) => item.decision === "KEEP")
    .map((item) => item.photoId);
}
export function runProgress(run: CullingRun) {
  if (!run.items.length) return 0;
  return (
    run.items.reduce(
      (sum, item) =>
        sum +
        (["SUCCEEDED", "FAILED", "CANCELLED"].includes(item.jobState)
          ? 1
          : Math.max(0, Math.min(1, item.progress || 0))),
      0,
    ) / run.items.length
  );
}
export function recommendationReason(group: CullingGroup) {
  if (group.kind === "EXACT")
    return "归一后的原始像素与尺寸一致。按综合参考分推荐；同分按稳定顺序选择。";
  if (group.kind === "SIMILAR")
    return "画面比例、亮度指纹与颜色分布接近，组内所有成员均匹配。推荐综合参考分较高的一张。";
  return "未找到满足分组条件的照片。本组仅此一张，建议仍由你确认。";
}

const stageLabels: Record<string, string> = {
  QUEUED: "等待引擎",
  STARTING: "准备分析",
  VERIFY_INPUT: "校验原图",
  DECODE: "解码照片",
  DECODED: "解码完成",
  NORMALIZE: "归一色彩",
  PIXEL_HASH: "核对原始像素",
  SAMPLE: "统计特征",
  ANALYZE: "统计特征",
  VERIFY_SOURCE: "复核原图",
  ANALYSIS_READY: "等待完成",
  COMPLETE: "分析完成",
  SUCCEEDED: "分析完成",
  CANCEL_REQUESTED: "正在取消",
  RETRY_WAIT: "等待重试",
};
export function cullingStage(stage: string) {
  return stageLabels[stage.toUpperCase()] ?? "等待进度更新";
}
const errorLabels: Record<string, string> = {
  INPUT_MISSING: "项目中的原图副本缺失，请恢复原文件后重试。",
  INPUT_INTEGRITY_FAILED: "原图副本校验不一致，请恢复导入时的原文件后重试。",
  SOURCE_MISMATCH: "原图信息已改变，请恢复原文件后重试。",
  INPUT_TOO_LARGE: "原图文件超过引擎限制，请使用较小的照片另建分析。",
  IMAGE_TOO_LARGE: "照片尺寸超过引擎限制，请使用较小的照片另建分析。",
  IMAGE_DECODE_FAILED: "照片无法解码，请检查原图是否损坏，修复后重试。",
  RAW_DECODE_FAILED:
    "RAW 照片无法解码，请检查原文件或转为 JPEG/PNG 后重新导入。",
  RAW_DECODER_UNAVAILABLE: "本机缺少 RAW 解码能力，请启用解码器后重试。",
  UNSUPPORTED_MULTI_IMAGE: "此文件包含多个照片视角，暂不支持；请导出需要的单张照片再导入。",
  UNSUPPORTED_IMAGE_FORMAT: "暂不支持此照片格式，请转为 JPEG/PNG 后重新导入。",
  UNSUPPORTED_PNG_BIT_DEPTH:
    "暂不支持此 PNG 位深，请转为 8 位 PNG 后重新导入。",
  UNSUPPORTED_COLOR_PROFILE: "暂不支持此色彩配置，请转为 sRGB 照片后重新导入。",
  MEMORY_BUDGET_EXCEEDED: "分析所需内存超过限制，请释放资源后重试。",
  TIMEOUT: "分析超时，请检查本机引擎后重试。",
  JOB_TIMEOUT: "分析超时，请检查本机引擎后重试。",
  CHILD_PROCESS_FAILED: "图像引擎意外退出，请检查本机引擎后重试。",
  LEASE_EXPIRED: "任务与引擎连接中断，请在连接恢复后重试。",
};
export function cullingFailure(code: string | null) {
  return errorLabels[code ?? ""] ?? "分析未完成，请检查本机引擎与原图后重试。";
}
