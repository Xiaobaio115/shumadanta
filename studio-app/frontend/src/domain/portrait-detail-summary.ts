import type { LocalAdjustment, SelectionMask } from "../api/types";
import { colorKeys, maskError } from "./mask-validation";
import {
  isPortraitDetail,
  portraitDetailLabel,
  type PortraitDetailLayer,
} from "./portrait-details";

export type PortraitDetailStatus = "disabled" | "empty" | "zero" | "configured";

export interface PortraitDetailSummaryEntry {
  id: string;
  label: string;
  status: PortraitDetailStatus;
  statusLabel: string;
}

export interface PortraitDetailSummary {
  total: number;
  entries: PortraitDetailSummaryEntry[];
}

const statusLabels: Record<PortraitDetailStatus, string> = {
  disabled: "已停用",
  empty: "尚未涂选",
  zero: "强度为零",
  configured: "已保留参数",
};

/**
 * The worker seeds BRUSH with zero, skips zero-opacity strokes, then inverts last.
 * A single-point ADD is valid; hardness zero still produces a soft brush.
 * Reuse the existing worker-aligned validation for each candidate ADD (including
 * all its points), rather than treating any recorded stroke as coverage.
 * Invalid draft strokes cannot establish coverage; this is not recipe validation.
 * Inverted brushes and other mask kinds cannot be declared empty from strokes.
 */
function hasNoAddCoverage(mask: SelectionMask): boolean {
  return mask.kind === "BRUSH" && !mask.inverted && !mask.strokes.some(stroke =>
    stroke.mode === "ADD" && stroke.opacity > 0 && maskError({
      kind: "BRUSH", version: 1, inverted: false, strokes: [stroke],
    }) === "",
  );
}

function detailStatus(layer: PortraitDetailLayer): PortraitDetailStatus {
  if (!layer.enabled) return "disabled";
  if (hasNoAddCoverage(layer.mask)) return "empty";
  // Include professional-mode color edits, not just the portrait tool controls.
  const zero = layer.kind === "LOCAL_TINT"
    ? layer.params.amount === 0
    : colorKeys.every(key => layer.params[key] === 0);
  return zero ? "zero" : "configured";
}

/**
 * Summarize recognized layers in input order, counting every retained layer.
 * Priority: disabled > empty > zero > configured. Zero is exact (including -0).
 * "configured" only means parameters are retained: later ERASE strokes, crop,
 * raster resolution, source pixels and other masks can still remove any effect.
 * No rasterization, normalization, deduplication or input mutation is performed.
 */
export function summarizePortraitDetails(layers: LocalAdjustment[]): PortraitDetailSummary {
  const entries = layers.filter(isPortraitDetail).map(layer => {
    const status = detailStatus(layer);
    return { id: layer.id, label: portraitDetailLabel(layer), status, statusLabel: statusLabels[status] };
  });
  return { total: entries.length, entries };
}
