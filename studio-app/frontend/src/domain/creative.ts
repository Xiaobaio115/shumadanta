import type { DrawableMaskKind } from "../api/types";
import type { CreativeLocal, Overlay, Recipe, SelectionMask, StickerShape } from "../api/types";
export const OVERLAY_LIMIT = 16;
export const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const optional = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).every(k => keys.includes(k));
const range = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const blank = /^[\p{White_Space}\u001c-\u001f]*$/u;
const hex = (v: unknown) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
export function creativeLocalError(kind: string, params: unknown): string {
  if (!object(params)) return "局部创作参数须为完整对象，未忽略这些数据。";
  if (kind === "LOCAL_TINT") return exact(params, ["color", "amount", "preserveLuminance"]) && hex(params.color) && range(params.amount, 0, 1) && typeof params.preserveLuminance === "boolean" ? "" : "妆发参数无效：颜色须为#RRGGBB、强度0–1、保留亮度须为布尔值。";
  if (kind === "LOCAL_BLUR") return exact(params, ["amount", "radius"]) && range(params.amount, 0, 1) && range(params.radius, .001, .03) ? "" : "局部模糊参数无效：强度0–1、半径0.001–0.03。";
  if (kind === "LOCAL_HEAL") return exact(params, ["amount", "sourceOffsetX", "sourceOffsetY", ...(Object.hasOwn(params, "method") ? ["method"] : [])]) && (!Object.hasOwn(params, "method") || params.method === "TEXTURE_V1" || params.method === "BOUNDARY_V1" || params.method === "TEXTURE_V2" || params.method === "BOUNDARY_V2") && range(params.amount, 0, 1) && range(params.sourceOffsetX, -1, 1) && range(params.sourceOffsetY, -1, 1) ? "" : "修补参数无效：强度0–1、取样偏移−1至1，或不支持的融合方式。";
  return "不支持此局部创作类型，未忽略这些数据。";
}
export function detailError(value: unknown): string {
  if (value === undefined) return "";
  if (!object(value) || !optional(value, ["denoise", "clarity", "clarityMethod", "colorDenoise", "superResolution"])) return "细节设置格式无效，含未知字段。";
  for (const k of ["denoise", "clarity"]) if (Object.hasOwn(value, k) && !range(value[k], 0, 1)) return "基础降噪与清晰度须为0–1的有限数值。";
  if (Object.hasOwn(value, "clarityMethod") && value.clarityMethod !== "CLARITY_PROTECTED_V1") return "不支持此清晰度处理方式，未忽略这些数据。";
  if (Object.hasOwn(value, "colorDenoise")) {
    const color = value.colorDenoise;
    if (!object(color) || !exact(color, ["method", "amount"]) || color.method !== "CHROMA_LOCAL_V1" || !range(color.amount, 0, 1)) return "彩色降噪格式无效：方式须为CHROMA_LOCAL_V1，强度须为0–1的有限数值。";
  }
  if (Object.hasOwn(value, "superResolution")) {
    const sr = value.superResolution;
    if (!object(sr) || !optional(sr, ["enabled", "scale", "modelId"]) || (Object.hasOwn(sr, "enabled") && typeof sr.enabled !== "boolean") || (Object.hasOwn(sr, "scale") && sr.scale !== 2) || (sr.enabled === true ? sr.modelId !== "fsrcnn-x2-v1" : (Object.hasOwn(sr, "modelId") && sr.modelId !== null))) return "2×超分须使用fsrcnn-x2-v1模型，关闭时模型须为null；未忽略这些数据。";
  }
  return "";
}
export function overlaysError(value: unknown): string {
  if (value === undefined) return "";
  if (!Array.isArray(value) || value.length > OVERLAY_LIMIT) return "文字与贴纸最多16层，须为数组。";
  const ids = new Set<string>();
  for (const layer of value) {
    if (!object(layer) || !["TEXT", "STICKER"].includes(layer.kind as string) || !exact(layer, ["id", "kind", "version", "enabled", "x", "y", "size", "rotation", "opacity", "color", ...(layer.kind === "TEXT" ? ["text", "font"] : ["shape"])])) return "文字或贴纸格式无效，含缺失或未知字段。";
    if (typeof layer.id !== "string" || blank.test(layer.id) || Array.from(layer.id).length > 100 || ids.has(layer.id)) return "文字与贴纸标识须唯一、非空白且不超过100个字符。";
    ids.add(layer.id);
    if (layer.version !== 1 || typeof layer.enabled !== "boolean" || !range(layer.x, 0, 1) || !range(layer.y, 0, 1) || !range(layer.size, .05, 1) || !range(layer.rotation, -180, 180) || !range(layer.opacity, 0, 1) || !hex(layer.color)) return "文字与贴纸参数无效，请检查位置、大小、角度、透明度与颜色。";
    if (layer.kind === "TEXT" && (typeof layer.text !== "string" || blank.test(layer.text) || Array.from(layer.text).length > 80 || layer.text.split("\n").length > 3 || layer.font !== "SYSTEM_SANS")) return "文字须为1–80个字符、最多3行，字体须为SYSTEM_SANS。";
    if (layer.kind === "STICKER" && !["STAR", "HEART", "CIRCLE", "RING"].includes(layer.shape as string)) return "仅支持星形、爱心、圆形与圆环四种内置贴纸。";
  }
  return "";
}
export function creativeError(recipe: Recipe) {
  if ((Object.hasOwn(recipe, "detail") && recipe.detail === undefined) || (Object.hasOwn(recipe, "overlays") && recipe.overlays === undefined)) return "细节或文字贴纸不能为undefined；只有省略字段才使用默认值。";
  return detailError(recipe.detail) || overlaysError(recipe.overlays);
}
export function normalizeCreative(recipe: Recipe) {
  const error = creativeError(recipe); if (error) return;
  recipe.detail = Object.assign({ denoise: 0, clarity: 0 }, recipe.detail, { superResolution: Object.assign({ enabled: false, scale: 2 as const, modelId: null }, recipe.detail?.superResolution) });
  recipe.overlays ??= [];
  for (const overlay of recipe.overlays) overlay.color = overlay.color.toUpperCase();
  for (const layer of recipe.localAdjustments) if (layer.kind === "LOCAL_TINT") layer.params.color = layer.params.color.toUpperCase();
}
export function createLocal(kind: CreativeLocal["kind"], maskKind: DrawableMaskKind): CreativeLocal {
  const base = { id: "creative-" + crypto.randomUUID(), version: 1 as const, enabled: true, mask: maskKind === "BRUSH" ? { kind: maskKind, version: 1 as const, inverted: false, strokes: [] } : { kind: maskKind, x1: .25, y1: maskKind === "RADIAL" ? .25 : .5, x2: .75, y2: maskKind === "RADIAL" ? .75 : .5, feather: .5, inverted: false } };
  if (kind === "LOCAL_TINT") return { ...base, kind, params: { color: "#70452E", amount: .45, preserveLuminance: true } };
  if (kind === "LOCAL_BLUR") return { ...base, kind, params: { amount: .5, radius: .008 } };
  return { ...base, kind, params: { amount: 1, sourceOffsetX: .1, sourceOffsetY: 0 } };
}
export function createOverlay(shape?: StickerShape): Overlay {
  const base = { id: "overlay-" + crypto.randomUUID(), version: 1 as const, enabled: true, x: .5, y: .5, size: .3, rotation: 0, opacity: 1, color: "#FFFFFF" };
  return shape ? { ...base, kind: "STICKER", shape } : { ...base, kind: "TEXT", text: "我的照片", font: "SYSTEM_SANS" };
}
