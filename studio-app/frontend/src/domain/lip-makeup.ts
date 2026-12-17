import type { FaceCandidate, LocalAdjustment, LocalTint, PolygonMask } from "../api/types";
import { landmarkPolygon } from "./landmark-polygon";

// MediaPipe FACE_LANDMARKS_LIPS, Apache-2.0. Each outer arc runs left to right;
// the corresponding inner arc returns right to left, leaving the mouth open.
// Source: mediapipe/tasks/python/vision/face_landmarker.py (bundled dependency).
export const LIP_ARCS = {
  upperOuter: [61,185,40,39,37,0,267,269,270,409,291],
  upperInner: [78,191,80,81,82,13,312,311,310,415,308],
  lowerOuter: [61,146,91,181,84,17,314,405,321,375,291],
  lowerInner: [78,95,88,178,87,14,317,402,318,324,308],
} as const;
export const LIP_COLORS = [
  { color: "#BA405B", label: "玫瑰" },
  { color: "#C66F61", label: "暖桃" },
  { color: "#93434B", label: "豆沙" },
] as const;
export const LIP_PREFIX = "auto-lip-";
export const isLipLayer = (layer: LocalAdjustment): layer is LocalTint => layer.kind === "LOCAL_TINT" && /^auto-lip-face-\d+-(upper|lower)$/.test(layer.id);
export const lipLayerLabel = (id: string) => `人脸 ${id.match(/face-(\d+)/)?.[1] ?? ""} · ${id.endsWith("upper") ? "上唇" : "下唇"}`;
export function lipMasks(face: FaceCandidate): [PolygonMask, PolygonMask] {
  return (["upper", "lower"] as const).map(part => landmarkPolygon(face,
    [...LIP_ARCS[`${part}Outer`], ...[...LIP_ARCS[`${part}Inner`]].reverse()], "唇部")) as [PolygonMask, PolygonMask];
}
export function lipLayers(face: FaceCandidate, color: string, amount: number): LocalTint[] {
  return lipMasks(face).map((mask, index) => ({
    id: `${LIP_PREFIX}${face.id}-${index === 0 ? "upper" : "lower"}`, kind: "LOCAL_TINT", version: 1, enabled: true,
    mask, params: { color: color.toUpperCase(), amount, preserveLuminance: true },
  }));
}
