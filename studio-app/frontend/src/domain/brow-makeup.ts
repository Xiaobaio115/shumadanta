import type { FaceCandidate, LocalAdjustment, LocalTint, PolygonMask } from "../api/types";
import { FACE_CONTOURS } from "./face-landmarks";
import { landmarkPolygon } from "./landmark-polygon";
export const BROW_COLORS = [
  { color: "#655044", label: "灰棕" },
  { color: "#79543E", label: "暖棕" },
  { color: "#4B4745", label: "柔黑" },
] as const;
export type BrowLayer = LocalTint & { id: `auto-brow-face-${number}-${"left" | "right"}` };
export const isBrowLayer = (layer: LocalAdjustment): layer is BrowLayer =>
  layer.kind === "LOCAL_TINT" && /^auto-brow-face-[1-9]\d*-(left|right)$/.test(layer.id);
export const browLayerLabel = (id: string) => `人脸 ${id.match(/face-(\d+)/)?.[1] ?? ""} · 画面${id.endsWith("left") ? "左" : "右"}眉`;
export function browMasks(face: FaceCandidate): [PolygonMask, PolygonMask] {
  const masks = [FACE_CONTOURS.browLeft, FACE_CONTOURS.browRight].map(ids => landmarkPolygon(face, ids, "眉部"));
  const centerX = (m: PolygonMask) => m.points.reduce((sum,p) => sum+p[0],0)/m.points.length;
  return masks.sort((a,b) => centerX(a)-centerX(b)) as [PolygonMask, PolygonMask];
}
export function browLayers(face: FaceCandidate, color: string, amount: number): LocalTint[] {
  if (!/^face-[1-9]\d*$/.test(face.id)) throw new Error("人脸标识无效，请重新定位。");
  return browMasks(face).map((mask, index) => ({
    id: `auto-brow-${face.id}-${index === 0 ? "left" : "right"}`, kind: "LOCAL_TINT", version: 1, enabled: true,
    mask, params: { color: color.toUpperCase(), amount, preserveLuminance: true },
  }));
}
