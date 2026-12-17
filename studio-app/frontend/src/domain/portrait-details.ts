import type { LocalAdjustment, LocalColor, LocalTint } from "../api/types";
import { zeroColor } from "./recipe";

export type PortraitDetailKind = "teeth" | "eyes" | "blush";
export type PortraitDetailLayer = LocalColor | LocalTint;
export type PortraitDetailField = "exposureEv" | "saturation" | "contrast" | "amount";
export const PORTRAIT_DETAILS = [
  { kind: "teeth", label: "牙齿净白", hint: "只涂选露出的牙齿，避开牙龈、嘴唇和口腔；通过减饱和与轻微提亮改善偏色。" },
  { kind: "eyes", label: "眼睛提亮", hint: "只涂选需要提亮的眼部小范围，避开眼睑和皮肤；不能去红眼、补全瞳孔或自动睁眼。" },
  { kind: "blush", label: "腮红上色", hint: "手动涂选脸颊，可分左右两处调整；默认保留原有明暗，可在下方蒙版参数调整。" },
] as const;
const PREFIX = "manual-portrait-";
export function portraitDetailKind(layer: LocalAdjustment | undefined): PortraitDetailKind | null {
  if (!layer) return null;
  for (const { kind } of PORTRAIT_DETAILS) {
    const prefix = PREFIX + kind + "-";
    if (layer.id.startsWith(prefix) && layer.id.length > prefix.length &&
      layer.kind === (kind === "blush" ? "LOCAL_TINT" : "LOCAL_COLOR")) return kind;
  }
  return null;
}
export const isPortraitDetail = (layer: LocalAdjustment | undefined): layer is PortraitDetailLayer => portraitDetailKind(layer) !== null;
export function portraitDetailLabel(layer: LocalAdjustment): string {
  return PORTRAIT_DETAILS.find(item => item.kind === portraitDetailKind(layer))?.label ?? "局部调整";
}
/** Empty coverage is deliberate: opening an entry must not guess a facial region. */
export function newPortraitDetail(kind: PortraitDetailKind, suffix: string): PortraitDetailLayer {
  const base = { id: PREFIX + kind + "-" + suffix, version: 1 as const, enabled: true,
    mask: { kind: "BRUSH" as const, version: 1 as const, inverted: false, strokes: [] } };
  if (kind === "blush") return { ...base, kind: "LOCAL_TINT", params: { color: "#d36f84", amount: .18, preserveLuminance: true } };
  return { ...base, kind: "LOCAL_COLOR", params: { ...zeroColor(),
    ...(kind === "teeth" ? { exposureEv: .2, saturation: -.35 } : { exposureEv: .15, contrast: .08 }) } };
}
interface DetailControl { key: PortraitDetailField; label: string; min: number; max: number; step: number; }
export function portraitDetailFields(kind: PortraitDetailKind | null): DetailControl[] {
  if (kind === "teeth") return [
    { key: "exposureEv", label: "牙齿提亮 EV", min: 0, max: 1, step: .01 },
    { key: "saturation", label: "牙齿饱和度", min: -1, max: 0, step: .01 },
  ];
  if (kind === "eyes") return [
    { key: "exposureEv", label: "眼部提亮 EV", min: 0, max: 1, step: .01 },
    { key: "contrast", label: "眼部对比度", min: 0, max: 1, step: .01 },
  ];
  return kind === "blush" ? [{ key: "amount", label: "腮红强度", min: 0, max: 1, step: .01 }] : [];
}
export function portraitDetailValue(layer: PortraitDetailLayer, key: PortraitDetailField): number | undefined {
  if (layer.kind === "LOCAL_TINT") return key === "amount" ? layer.params.amount : undefined;
  return key === "amount" ? undefined : layer.params[key];
}
/** Only the explicit control changes; custom ranges, disabled state and other parameters survive. */
export function withPortraitDetailValue(layer: PortraitDetailLayer, key: PortraitDetailField, value: number): PortraitDetailLayer | null {
  const field = portraitDetailFields(portraitDetailKind(layer)).find(item => item.key === key);
  if (!field || !Number.isFinite(value) || value < field.min || value > field.max) return null;
  if (layer.kind === "LOCAL_TINT") return key === "amount" ? { ...layer, params: { ...layer.params, amount: value } } : null;
  return key !== "amount" ? { ...layer, params: { ...layer.params, [key]: value } } : null;
}
export function withPortraitDetailColor(layer: PortraitDetailLayer, color: string): LocalTint | null {
  if (portraitDetailKind(layer) !== "blush" || layer.kind !== "LOCAL_TINT" || !/^#[0-9a-f]{6}$/i.test(color)) return null;
  return { ...layer, params: { ...layer.params, color } };
}
