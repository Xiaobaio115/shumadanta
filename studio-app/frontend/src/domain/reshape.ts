import { advancedColorError } from "./advanced-color";
import { targetsError } from "./parametric-geometry";
import { creativeError, normalizeCreative } from "./creative";
import type { ManualControlPoint, Photo, Recipe } from "../api/types";
import { recipeMasksError, normalizeBackground } from "./mask-validation";
export const RESHAPE_LIMIT = 16;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const range = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const blank = /^[\u0009-\u000D\u001C-\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]*$/;
export function geometryError(value: unknown): string {
  if (!object(value) || !exact(value, ["targets", "manualControlPoints"])) return "液化数据无效：geometry 须完整包含 targets 和 manualControlPoints，不能含未知字段。";
  if (!Array.isArray(value.targets)) return "液化目标须为数组。";
  const targetError = targetsError(value.targets); if (targetError) return targetError;
  if (!Array.isArray(value.manualControlPoints) || value.manualControlPoints.length > RESHAPE_LIMIT) return "手动液化最多16个控制点。";
  const ids = new Set<string>();
  for (const point of value.manualControlPoints) {
    if (!object(point) || !exact(point, ["id", "kind", "version", "enabled", "x", "y", "dx", "dy", "radius", "strength"])) return "液化控制点格式无效，含缺失或未知字段。";
    if (typeof point.id !== "string" || blank.test(point.id) || Array.from(point.id).length > 100 || ids.has(point.id)) return "液化点标识须唯一、非空白且不超过100个字符。";
    ids.add(point.id);
    if (point.kind !== "TRANSLATE" || point.version !== 1 || !Number.isInteger(point.version) || typeof point.enabled !== "boolean") return "不支持此液化类型、版本或启用状态，未忽略这些数据。";
    if (!range(point.x, 0, 1) || !range(point.y, 0, 1) || !range(point.dx, -.15, .15) || !range(point.dy, -.15, .15) || !range(point.radius, .02, .5) || !range(point.strength, 0, 1)) return "液化参数无效：坐标0–1、位移±15%、范围2–50%、强度0–100%，须为有限数值。";
    if (Math.hypot(point.dx, point.dy) > Math.min(point.radius / 2, .15) + 1e-12) return "液化位移不能超过范围的一半或原图短边的15%。";
  }
  return "";
}
export function recipeEditError(recipe: Recipe): string {
  return (Object.hasOwn(recipe, "advancedColor") ? advancedColorError(recipe.advancedColor) : "") || (Object.hasOwn(recipe, "geometry") ? geometryError(recipe.geometry) : "") || recipeMasksError(recipe) || creativeError(recipe);
}
export function normalizeEditableRecipe(recipe: Recipe): void {
  const error = recipeEditError(recipe); if (error) return;
  normalizeCreative(recipe);
  // Only an omitted geometry receives a default. Future geometry must never be erased.
  if (!Object.hasOwn(recipe, "geometry")) recipe.geometry = { targets: [], manualControlPoints: [] };
  normalizeBackground(recipe);
}
export function clampVector(dx: number, dy: number, radius: number) {
  const length = Math.hypot(dx, dy), limit = Math.min(radius / 2, .15);
  const scale = length > limit ? limit / length : 1;
  return { dx: dx * scale, dy: dy * scale };
}
export function sourceDimensions(photo: Pick<Photo, "width" | "height" | "orientation">, fallback: { width: number; height: number }) {
  if (!photo.width || !photo.height) return fallback;
  // Ingest stores the decoded, upright grid. EXIF orientation identifies the original only.
  return { width: photo.width, height: photo.height };
}
export function pointPixels(point: ManualControlPoint, size: { width: number; height: number }) {
  const short = Math.min(size.width, size.height), x = point.x * (size.width - 1), y = point.y * (size.height - 1);
  return { x, y, endX: x + point.dx * short, endY: y + point.dy * short, centerX: x + point.dx * short * point.strength, centerY: y + point.dy * short * point.strength, radius: point.radius * short };
}
export function dragVector(start: { x: number; y: number }, end: { x: number; y: number }, size: { width: number; height: number }, radius: number) {
  const short = Math.min(size.width, size.height);
  return clampVector((end.x - start.x) * (size.width - 1) / short, (end.y - start.y) * (size.height - 1) / short, radius);
}
