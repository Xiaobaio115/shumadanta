import type { AlphaMask, LocalAdjustment, LocalTint } from "../api/types";
export const HAIR_LAYER_ID = "auto-hair";
export const HAIR_COLORS = [
  { color: "#76503B", label: "栗棕" },
  { color: "#864552", label: "莓红" },
  { color: "#56507D", label: "雾紫" },
] as const;
export type HairLayer = LocalTint & { mask: AlphaMask };
export const isHairLayer = (layer: LocalAdjustment): layer is HairLayer =>
  layer.id === HAIR_LAYER_ID && layer.kind === "LOCAL_TINT" && layer.mask.kind === "ALPHA";
export function hairLayer(color: string, amount: number): HairLayer {
  return { id: HAIR_LAYER_ID, kind: "LOCAL_TINT", version: 1, enabled: true,
    mask: { kind: "ALPHA", version: 1, inverted: false, feather: 0, classes: ["HAIR"] },
    params: { color: color.toUpperCase(), amount, preserveLuminance: true } };
}
// Background shortcuts may reuse only a neutral, whole-person mask. In
// particular, recolouring hair must never become the foreground of a cutout.
export const isBackgroundSubject = (layer: LocalAdjustment) =>
  layer.kind === "LOCAL_EXPOSURE" && layer.exposureEv === 0 && layer.mask.kind === "ALPHA" &&
  !layer.mask.inverted && layer.mask.classes.length === 0;
