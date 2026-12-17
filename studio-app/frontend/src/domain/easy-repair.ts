import type { LocalAdjustment, LocalHeal, OrdinaryMask, SelectionMask } from "../api/types";
import { validMask, type MaskPoint } from "./masks";

export type RepairMask = OrdinaryMask & { kind: "RADIAL" };
export type RepairLayer = LocalHeal & { mask: RepairMask };
export function isRepairLayer(layer: LocalAdjustment | undefined): layer is RepairLayer {
  return layer?.kind === "LOCAL_HEAL" && layer.mask.kind === "RADIAL" && !layer.mask.inverted;
}
export function repairCenter(mask: RepairMask): MaskPoint {
  return { x: (mask.x1 + mask.x2) / 2, y: (mask.y1 + mask.y2) / 2 };
}
export function repairSource(layer: RepairLayer): MaskPoint {
  const center = repairCenter(layer.mask);
  return { x: center.x + layer.params.sourceOffsetX, y: center.y + layer.params.sourceOffsetY };
}
export function repairHasSource(layer: RepairLayer): boolean {
  return layer.params.sourceOffsetX !== 0 || layer.params.sourceOffsetY !== 0;
}
// Keep the complete source footprint inside the original photograph. This is
// expressed in source coordinates, independent of framing, zoom and pan.
export function clampRepairSource(mask: RepairMask, point: MaskPoint): MaskPoint | null {
  if (!validMask(mask) || ![point.x, point.y].every(Number.isFinite)) return null;
  const rx = (mask.x2 - mask.x1) / 2, ry = (mask.y2 - mask.y1) / 2;
  return { x: Math.max(rx, Math.min(1 - rx, point.x)), y: Math.max(ry, Math.min(1 - ry, point.y)) };
}
export function withRepairSource(layer: RepairLayer, point: MaskPoint): RepairLayer | null {
  const source = clampRepairSource(layer.mask, point);
  if (!source) return null;
  const center = repairCenter(layer.mask);
  return { ...layer, params: { ...layer.params, sourceOffsetX: source.x - center.x, sourceOffsetY: source.y - center.y } };
}
export function withRepairRange(layer: RepairLayer, mask: SelectionMask): RepairLayer | null {
  if (mask.kind !== "RADIAL" || mask.inverted || !validMask(mask)) return null;
  const next = { ...layer, mask: { ...mask, kind: "RADIAL" as const } };
  // Unsampled targets remain identity operations. Existing samples stay at their
  // absolute source point when moving/resizing the target (clamped only at edges).
  return withRepairSource(next, repairHasSource(layer) ? repairSource(layer) : repairCenter(next.mask));
}
export function repairSourceWasClamped(layer: RepairLayer): boolean {
  const source = repairSource(layer), safe = clampRepairSource(layer.mask, source);
  return !!safe && (Math.abs(safe.x - source.x) > 1e-9 || Math.abs(safe.y - source.y) > 1e-9);
}
export function newRepairLayer(id: string): RepairLayer {
  return { id, kind: "LOCAL_HEAL", version: 1, enabled: true,
    mask: { kind: "RADIAL", x1: .48, y1: .48, x2: .52, y2: .52, feather: .5, inverted: false },
    params: { amount: 1, sourceOffsetX: 0, sourceOffsetY: 0, method: "BOUNDARY_V2" } };
}
