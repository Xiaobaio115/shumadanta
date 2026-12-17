import type { ColorParams } from "../api/types";
import { zeroColor } from "./recipe";

export interface ColorPreset {
  id: string;
  name: string;
  description: string;
  params: ColorParams;
}
export interface ColorSuggestion {
  algorithm: "luma-rules-v1";
  params: ColorParams;
  reasons: string[];
  warnings: string[];
  stats: {
    validPixels: number;
    medianLuminance: number;
    shadowFraction: number;
    highlightFraction: number;
  };
}
const preset = (
  id: string, name: string, description: string, values: Partial<ColorParams>,
): ColorPreset => Object.freeze({
  id, name, description, params: Object.freeze({ ...zeroColor(), ...values }),
});
export const colorPresets: readonly ColorPreset[] = Object.freeze([
  preset("natural", "自然通透", "轻提亮度与阴影，适合日常照片的温和起点。", {
    exposureEv: 0.15, contrast: 0.06, highlights: -0.15, shadows: 0.18, saturation: 0.05,
  }),
  preset("soft", "柔和人像", "降低反差和高光；只调整色彩，不磨皮或改变五官。", {
    exposureEv: 0.1, temperatureOffset: 0.05, contrast: -0.12, highlights: -0.2,
    shadows: 0.12, saturation: -0.06,
  }),
  preset("warm", "暖调日光", "温暖色调与适度明亮感，可降低强度保留原片气氛。", {
    exposureEv: 0.15, temperatureOffset: 0.25, tint: 0.03, contrast: 0.08,
    highlights: -0.18, shadows: 0.1, saturation: 0.1,
  }),
  preset("cool", "冷调静谧", "偏冷、低饱和的色彩，适合尝试安静的画面气氛。", {
    exposureEv: -0.05, temperatureOffset: -0.2, contrast: 0.04,
    highlights: -0.15, shadows: 0.1, saturation: -0.18,
  }),
  preset("mono", "黑白光影", "移除色彩并稍加反差，突出已有的明暗关系。", {
    contrast: 0.14, highlights: -0.12, shadows: 0.08, saturation: -1,
  }),
]);
const fields = Object.keys(zeroColor()) as (keyof ColorParams)[];
const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, value));
const rounded = (value: number) => Math.round(value * 1000) / 1000;

/** Interpolate from a captured draft, never from the previously blended result. */
export function blendColor(base: ColorParams, target: ColorParams, strength: number): ColorParams {
  if (!Number.isFinite(strength)) throw new Error("强度必须是有限数值。");
  const amount = clamp(strength, 0, 1);
  const result = zeroColor();
  for (const key of fields) {
    if (!Number.isFinite(base[key]) || !Number.isFinite(target[key]))
      throw new Error("调色参数必须是有限数值。");
    const limit = key === "exposureEv" ? 5 : 1;
    if (Math.abs(base[key]) > limit) throw new Error("当前调色参数超出范围。");
    // Exact zero is needed for no-op detection and must not round existing values.
    result[key] = amount === 0 ? base[key] : amount === 1 ? clamp(target[key], -limit, limit) : clamp(
      base[key] + (clamp(target[key], -limit, limit) - base[key]) * amount, -limit, limit,
    );
  }
  return result;
}

const linear = Array.from({ length: 256 }, (_, byte) => {
  const value = byte / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
});

/** Bounded, deterministic luminance heuristic. It cannot infer photographic intent. */
export function analyzePixels(
  rgba: Uint8Array | Uint8ClampedArray, width: number, height: number,
): ColorSuggestion {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width * height > 1024 * 1024 || rgba.length !== width * height * 4)
    throw new Error("分析像素尺寸无效或超出采样上限。");
  const histogram = new Float64Array(1024);
  let weight = 0, validPixels = 0, shadows = 0, highlights = 0;
  for (let offset = 0; offset < rgba.length; offset += 4) {
    const alpha = rgba[offset + 3]! / 255;
    if (alpha < 16 / 255) continue;
    const luminance = 0.2126 * linear[rgba[offset]!]! +
      0.7152 * linear[rgba[offset + 1]!]! + 0.0722 * linear[rgba[offset + 2]!]!;
    histogram[Math.min(1023, Math.floor(luminance * 1023))]! += alpha;
    weight += alpha;
    validPixels++;
    if (luminance < 0.04) shadows += alpha;
    if (luminance > 0.9) highlights += alpha;
  }
  if (weight < 1) throw new Error("图片没有足够的可见像素，无法生成调色建议。");
  function quantile(fraction: number) {
    let sum = 0;
    for (let i = 0; i < histogram.length; i++) {
      sum += histogram[i]!;
      if (sum >= weight * fraction) return i / 1023;
    }
    return 1;
  }
  const low = quantile(0.1), middle = quantile(0.5), high = quantile(0.9);
  const shadowFraction = shadows / weight, highlightFraction = highlights / weight;
  const params = zeroColor();
  const warnings = ["依据原始预览的明暗统计生成；夜景、剪影和艺术曝光请按拍摄意图判断。"];
  const reasons: string[] = [];
  if (weight / (width * height) < 0.5)
    warnings.push("透明区域已排除；半透明像素按可见程度加权，建议只反映可见内容。");
  if (high - low < 0.008) {
    warnings.push("可见画面的明暗差异很小，无法可靠判断曝光意图，保持当前候选为中性参数。");
  } else {
    if (middle < 0.12) params.exposureEv = clamp(0.35 * Math.log2(0.18 / Math.max(0.02, middle)), 0, 0.75);
    else if (middle > 0.3) params.exposureEv = clamp(0.35 * Math.log2(0.18 / middle), -0.65, 0);
    // Protect the already bright tenth of the frame from a global exposure lift.
    if (params.exposureEv > 0 && high > 0)
      params.exposureEv = Math.min(params.exposureEv, Math.max(0, Math.log2(0.97 / high)));
    if (shadowFraction > 0.25) params.shadows = clamp(0.15 + 0.25 * shadowFraction, 0, 0.35);
    if (highlightFraction > 0.02 || high > 0.8)
      params.highlights = -clamp(0.1 + 0.5 * highlightFraction, 0.1, 0.4);
    if (shadowFraction > 0.35 && highlightFraction > 0.08) {
      params.exposureEv = Math.min(params.exposureEv, 0.15);
      warnings.push("暗部和亮部同时较多，已限制整体提亮；请重点检查高光与阴影。");
    }
  }
  for (const key of fields) params[key] = rounded(params[key]);
  if (params.exposureEv !== 0)
    reasons.push(`整体明暗建议${params.exposureEv > 0 ? "提高" : "降低"}曝光 ${Math.abs(params.exposureEv).toFixed(2)} EV。`);
  if (params.shadows > 0) reasons.push(`暗部占比较高，建议轻提阴影 ${params.shadows.toFixed(2)}。`);
  if (params.highlights < 0) reasons.push(`亮部占比较高，建议压低高光 ${Math.abs(params.highlights).toFixed(2)}。`);
  if (!reasons.length) reasons.push("没有检测到适合保守修正的明暗问题，建议保持中性调色。");
  reasons.push("不自动改变白平衡、饱和度或人物细节；此结果不代表美学评分。");
  return { algorithm: "luma-rules-v1", params, reasons, warnings,
    stats: { validPixels, medianLuminance: middle, shadowFraction, highlightFraction } };
}

/** Only reads the current app's real original-preview artifact, never external images. */
export async function suggestColorFromImage(url: string, signal?: AbortSignal): Promise<ColorSuggestion> {
  signal?.throwIfAborted();
  const address = new URL(url, window.location.href);
  if (address.origin !== window.location.origin || !address.pathname.startsWith("/api/v1/artifacts/"))
    throw new Error("请选择本机照片的原始预览进行分析。");
  const response = await fetch(address.href, { signal, credentials: "same-origin" });
  if (!response.ok) throw new Error(`原始预览读取失败（${response.status}）。`);
  const blob = await response.blob();
  signal?.throwIfAborted();
  if (!blob.type.startsWith("image/") || blob.size > 32 * 1024 * 1024)
    throw new Error("原始预览不是有效的小尺寸图像。");
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(blob);
    signal?.throwIfAborted();
    if (!bitmap.width || !bitmap.height || bitmap.width > 1600 || bitmap.height > 1600)
      throw new Error("原始预览超过分析尺寸上限。");
    const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("当前浏览器无法读取图像像素。");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    signal?.throwIfAborted();
    return analyzePixels(pixels.data, pixels.width, pixels.height);
  } finally {
    bitmap?.close();
  }
}
