import type { BrushMask, BrushStroke } from "../api/types";

const f32 = Math.fround;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

function applyAt(
  weight: number, stroke: BrushStroke, width: number, height: number, px: number, py: number,
): number {
  const { points, opacity, mode, hardness } = stroke;
  if (!points.length || opacity === 0 || (mode === "ERASE" && weight === 0)) return weight;

  const radius = stroke.radius * Math.min(width, height);
  let ax = points[0]![0] * width, ay = points[0]![1] * height;
  let distance2 = Infinity;
  // One minimum for the whole stroke, including retraced segments and crossings.
  for (let i = 1; i < points.length; i++) {
    const point = points[i]!;
    const bx = point[0] * width, by = point[1] * height;
    const dx = bx - ax, dy = by - ay;
    if (dx === 0 && dy === 0) continue;
    const x = px - ax, y = py - ay;
    const length2 = dx * dx + dy * dy;
    const t = length2 === 0 ? 0 : clamp01((x * dx + y * dy) / length2);
    const ex = x - t * dx, ey = y - t * dy;
    distance2 = Math.min(distance2, ex * ex + ey * ey);
    if (distance2 === 0) break;
    ax = bx;
    ay = by;
  }
  // The worker collapses consecutive duplicates before handling a single dab.
  if (distance2 === Infinity) {
    const x = px - ax, y = py - ay;
    distance2 = x * x + y * y;
  }

  // Match masks.py: float64 geometry, then float32 at each NumPy operation.
  const coverage = hardness === 1
    ? Number(distance2 <= radius * radius)
    : clamp01((1 - Math.sqrt(distance2) / radius) / (1 - hardness));
  const alpha = f32(f32(coverage) * f32(opacity));
  return mode === "ADD"
    ? f32(weight + f32(f32(1 - weight) * alpha))
    : f32(weight * f32(1 - alpha));
}

/** Sample one source pixel. O(total stroke points) time and O(1) extra space. */
export function brushCoverageAt(
  mask: BrushMask, width: number, height: number, x: number, y: number,
  pending?: BrushStroke | null,
): number | null {
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0
    || !Number.isFinite(x) || x < 0 || x > 1 || !Number.isFinite(y) || y < 0 || y > 1) {
    return null;
  }
  const px = Math.min(Math.floor(x * width), width - 1) + 0.5;
  const py = Math.min(Math.floor(y * height), height - 1) + 0.5;
  let weight = 0;
  for (const stroke of mask.strokes) weight = applyAt(weight, stroke, width, height, px, py);
  if (pending) weight = applyAt(weight, pending, width, height, px, py);
  return mask.inverted ? f32(1 - weight) : weight;
}
