import { skinRangeError } from "./skin-range";
import { creativeLocalError } from "./creative";
import type { AlphaMask, Background, BrushMask, LocalAdjustment, Recipe, SelectionMask } from "../api/types";
import { validMask } from "./masks";
import { polygonV2Error } from "./polygon-geometry";
export const MASK_LIMITS = { layers: 8, strokes: 64, strokePoints: 256, maskPoints: 2048, recipePoints: 8192 } as const;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const range = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
export const colorKeys = ["exposureEv", "temperatureOffset", "tint", "contrast", "highlights", "shadows", "saturation"] as const;
export const maskPointCount = (mask: SelectionMask) => mask.kind === "BRUSH" || mask.kind === "ALPHA" ? (mask.strokes ?? []).reduce((n, s) => n + s.points.length, 0) : mask.kind === "POLYGON" ? mask.points.length + (mask.version === 2 ? mask.holes.reduce((n, ring) => n + ring.length, 0) : 0) : 0;
export const recipePointCount = (layers: LocalAdjustment[]) => layers.reduce((n, l) => n + maskPointCount(l.mask), 0);
export function maskError(value: unknown, pointMin = 0, pointMax = 1, radiusMin = .002, radiusMax = .5): string {
  if (!object(value) || typeof value.inverted !== "boolean") return "范围无效：蒙版格式不正确。";
  if (value.kind === "PROTECTED_RADIAL") {
    if (!exact(value, ["kind", "version", "x1", "y1", "x2", "y2", "feather", "inverted", "protection", "features"]) || value.version !== 1 || !range(value.protection, 0, 1) || !validMask(value as unknown as import("../api/types").ManualMask))
      return "五官保护范围或强度无效。";
    const ids = ["eye-1", "eye-2", "mouth"];
    if (!Array.isArray(value.features) || value.features.length !== 3 || value.features.some((f, i) =>
      !object(f) || !exact(f, ["id", "x", "y", "rx", "ry", "angle", "enabled"]) || f.id !== ids[i] || typeof f.enabled !== "boolean" || !range(f.x, 0, 1) || !range(f.y, 0, 1) || !range(f.rx, .01, 1) || !range(f.ry, .01, 1) || !range(f.angle, -180, 180)))
      return "五官保护点无效，请重新检测或手动创建选区。";
    return "";
  }
  if (value.kind === "ALPHA") {
    if (!exact(value, ["kind", "version", "inverted", "feather", "classes", ...([2, 3, 4].includes(value.version as number) ? ["strokes"] : []), ...([3, 4].includes(value.version as number) ? ["offsetX", "offsetY"] : []), ...(value.version === 4 ? ["scale", "rotation"] : [])]) || ![1, 2, 3, 4].includes(value.version as number) || !range(value.feather, 0, .05))
      return "AI 主体蒙版格式不正确：羽化须为0–5%。";
    const names = ["HAIR", "BODY_SKIN", "FACE_SKIN", "CLOTHES", "ACCESSORY"];
    if (!Array.isArray(value.classes) || value.classes.length > names.length || value.classes.some(n => !names.includes(n as string)))
      return "AI 主体蒙版的类别无效。";
    if ([3, 4].includes(value.version as number) && (!range(value.offsetX, -1, 1) || !range(value.offsetY, -1, 1))) return "蒙版位移须在原图宽高的正负100%以内。";
    if (value.version === 4) {
      if (!range(value.scale, .25, 4) || !range(value.rotation, -180, 180)) return "蒙版等比缩放须为25–400%，旋转须为−180至180度。";
      return maskError({ kind: "BRUSH", version: 1, inverted: false, strokes: value.strokes }, -1e9, 1e9, .0000025, 2);
    }
    return value.version === 3 ? maskError({ kind: "BRUSH", version: 1, inverted: false, strokes: value.strokes }, -1, 2, .00001, .5)
      : value.version === 2 ? maskError({ kind: "BRUSH", version: 1, inverted: false, strokes: value.strokes }, 0, 1, .00001, .5) : "";
  }
  if (value.kind === "POLYGON") {
    if (value.version === 2) {
      if (!exact(value, ["kind", "version", "inverted", "feather", "points", "holes"]) || !range(value.feather, 0, .05)) return "选区格式不正确：羽化须为0–5%。";
      return polygonV2Error(value.points, value.holes);
    }
    if (!exact(value, ["kind", "version", "inverted", "feather", "points"]) || value.version !== 1 || !range(value.feather, 0, .05)) return "选区格式不正确：羽化须为0–5%。";
    const points = value.points;
    if (!Array.isArray(points) || points.length < 3 || points.length > MASK_LIMITS.strokePoints) return "选区须有3–256个顶点。";
    let area = 0;
    for (let i = 0; i < points.length; i++) {
      const p = points[i], q = points[(i + 1) % points.length];
      if (!Array.isArray(p) || p.length !== 2 || !p.every(n => range(n, 0, 1)) || !Array.isArray(q) || q.length !== 2 || !q.every(n => range(n, 0, 1))) return "选区顶点无效，须为照片范围内的坐标。";
      area += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(area) / 2 < 1e-6 ? "选区面积过小，请圈出更大范围。" : "";
  }
  if (value.kind !== "BRUSH") {
    if (!exact(value, ["kind", "x1", "y1", "x2", "y2", "feather", "inverted"]) || !validMask(value as unknown as import("../api/types").ManualMask))
      return "范围无效：椭圆宽高或渐变距离至少为原图的1%。";
    return "";
  }
  if (!exact(value, ["kind", "version", "inverted", "strokes"]) || value.version !== 1 || !Array.isArray(value.strokes)) return "范围无效：画笔格式不正确。";
  if (value.strokes.length > MASK_LIMITS.strokes) return "每个蒙版最多64笔，请撤回末笔或新建蒙版。";
  let count = 0;
  for (const stroke of value.strokes) {
    if (!object(stroke) || !exact(stroke, ["mode", "radius", "hardness", "opacity", "points"]) || !["ADD", "ERASE"].includes(stroke.mode as string) || !range(stroke.radius, radiusMin, radiusMax) || !range(stroke.hardness, 0, 1) || !range(stroke.opacity, 0, 1)) return `画笔参数无效：半径${radiusMin * 100}–${radiusMax * 100}%，硬度与不透明度0–100%。`;
    if (!Array.isArray(stroke.points) || stroke.points.length < 1 || stroke.points.length > MASK_LIMITS.strokePoints) return "每笔须有1–256个点；超限的整笔已取消，请分段绘制。";
    for (const p of stroke.points) if (!Array.isArray(p) || p.length !== 2 || !p.every(n => range(n, pointMin, pointMax))) return "画笔坐标无效，须在允许的坐标范围内。";
    count += stroke.points.length;
  }
  return count > MASK_LIMITS.maskPoints ? "每个蒙版最多2048个点，请撤回末笔或新建蒙版。" : "";
}
export function localLayersError(value: unknown): string {
  if (!Array.isArray(value) || value.length > MASK_LIMITS.layers) return "最多8个蒙版，请删除不需要的蒙版后再添加。";
  const ids = new Set<string>(); let points = 0;
  for (const layer of value) {
    if (!object(layer) || !["LOCAL_EXPOSURE", "LOCAL_COLOR", "LOCAL_RETOUCH", "LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL"].includes(layer.kind as string) || !exact(layer, ["id", "kind", "version", "enabled", "mask", layer.kind === "LOCAL_EXPOSURE" ? "exposureEv" : "params"])) return "局部调整格式无效，含缺失或未知字段。";
    if (typeof layer.id !== "string" || /^[\p{White_Space}\u001c-\u001f]*$/u.test(layer.id) || Array.from(layer.id).length > 100 || ids.has(layer.id)) return "蒙版名称标识须唯一、非空且不超过100个字符。";
    ids.add(layer.id);
    if (layer.version !== 1 || typeof layer.enabled !== "boolean") return "局部调整版本或启用状态无效。";
    if (layer.kind === "LOCAL_EXPOSURE") {
      if (!range(layer.exposureEv, -5, 5)) return "局部曝光须为−5至5之间的数值。";
    } else if (["LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL"].includes(layer.kind as string)) {
      const error = creativeLocalError(layer.kind as string, layer.params); if (error) return error;
    } else if (layer.kind === "LOCAL_RETOUCH") {
      if (!object(layer.params) || !exact(layer.params, ["amount", "radius", "detailProtection", ...(Object.hasOwn(layer.params, "skinRange") ? ["skinRange"] : []), ...(Object.hasOwn(layer.params, "sharedProtection") ? ["sharedProtection"] : [])]) || !range(layer.params.amount, 0, 1) || !range(layer.params.radius, .001, .03) || !range(layer.params.detailProtection, 0, 1)) return "柔肤参数无效：强度与细节保护须为0–100%，半径须为0.1–3%。";
      if (Object.hasOwn(layer.params, "sharedProtection")) {
        const value = layer.params.sharedProtection;
        if (!object(value) || !exact(value, ["version", "enabled"]) || value.version !== 1 || typeof value.enabled !== "boolean") return "多人五官保护设置无效。";
      }
      if (Object.hasOwn(layer.params, "skinRange")) { const error = skinRangeError(layer.params.skinRange); if (error) return error; }
    } else if (!object(layer.params) || !exact(layer.params, [...colorKeys]) || !colorKeys.every(k => range((layer.params as Record<string, unknown>)[k], k === "exposureEv" ? -5 : -1, k === "exposureEv" ? 5 : 1))) return "局部色彩须包含全部七项有效数值；曝光−5至5，其余−1至1。";
    const error = maskError(layer.mask); if (error) return error;
    points += maskPointCount(layer.mask as SelectionMask);
  }
  return points > MASK_LIMITS.recipePoints ? "整张照片最多8192个画笔点，请撤回笔画或删除蒙版。" : "";
}
export const keepBackground = (): Background => ({ mode: "KEEP", foregroundMaskId: null, backgroundBlobId: null });
export function backgroundError(value: unknown, layers: LocalAdjustment[]): string {
  if (value === undefined) return "";
  if (!object(value) || !["KEEP", "TRANSPARENT", "SOLID", "IMAGE"].includes(value.mode as string) || !exact(value, ["mode", "foregroundMaskId", "backgroundBlobId", ...(value.mode === "SOLID" ? ["color"] : value.mode === "IMAGE" ? ["positionX", "positionY"] : [])]) || (value.mode !== "IMAGE" && value.backgroundBlobId !== null)) return "背景设置格式无效。";
  if (value.mode === "IMAGE" && (typeof value.backgroundBlobId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value.backgroundBlobId) || !range(value.positionX, 0, 1) || !range(value.positionY, 0, 1))) return "请选择背景图片，焦点位置须在0–100%之间。";
  if (value.mode === "KEEP") return value.foregroundMaskId === null ? "" : "保留原背景时不应引用蒙版。";
  if (!layers.some(l => l.id === value.foregroundMaskId)) return "请选择当前照片中的保留区域蒙版。";
  return value.mode === "SOLID" && (typeof value.color !== "string" || !/^#[0-9a-f]{6}$/i.test(value.color)) ? "背景颜色须为#加6位十六进制颜色。" : "";
}
export function recipeMasksError(recipe: Pick<Recipe, "localAdjustments" | "background">): string {
  return localLayersError(recipe.localAdjustments) || backgroundError(recipe.background, recipe.localAdjustments);
}
export function normalizeBackground(recipe: Recipe): void {
  if (recipe.background === undefined) recipe.background = keepBackground();
  if (recipe.background.mode === "SOLID") recipe.background.color = recipe.background.color.toUpperCase();
}
export function strokeCapacityError(mask: BrushMask | AlphaMask, layers: LocalAdjustment[], newPoints: number): string {
  if ((mask.strokes?.length ?? 0) >= MASK_LIMITS.strokes) return "每个蒙版最多64笔，请撤回末笔或新建蒙版。";
  if (newPoints > MASK_LIMITS.strokePoints) return "单笔超过256个点，整笔已取消，请分段绘制。";
  if (maskPointCount(mask) + newPoints > MASK_LIMITS.maskPoints) return "每个蒙版最多2048个点，整笔已取消，请撤回末笔或新建蒙版。";
  if (recipePointCount(layers) + newPoints > MASK_LIMITS.recipePoints) return "整张照片最多8192个画笔点，整笔已取消，请撤回笔画或删除蒙版。";
  return "";
}
