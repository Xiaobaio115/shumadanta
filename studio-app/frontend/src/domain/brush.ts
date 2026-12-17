import type { BrushMask, BrushStroke } from "../api/types";
import type { MaskPoint } from "./masks";
const clamp = (n: number) => Math.max(0, Math.min(1, n));
// Recipes store strokes before inversion. The tools act on the visible selection.
export function visibleStrokeMode(erase: boolean, inverted: boolean): BrushStroke["mode"] {
  return erase !== inverted ? "ERASE" : "ADD";
}
export function moveBrush(mask: BrushMask, start: MaskPoint, end: MaskPoint): BrushMask {
  // A common bounded displacement preserves the entire path, including eraser strokes.
  const points = mask.strokes.flatMap(s => s.points);
  if (!points.length) return { ...mask, strokes: [] };
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const dx = Math.max(-Math.min(...xs), Math.min(1 - Math.max(...xs), end.x - start.x));
  const dy = Math.max(-Math.min(...ys), Math.min(1 - Math.max(...ys), end.y - start.y));
  return { ...mask, strokes: mask.strokes.map(s => ({ ...s, points: s.points.map(p => [clamp(p[0] + dx), clamp(p[1] + dy)]) })) };
}
export function imagePoint(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }, bounded = true): MaskPoint {
  const x = (clientX - rect.left) / rect.width, y = (clientY - rect.top) / rect.height;
  return { x: bounded ? clamp(x) : x, y: bounded ? clamp(y) : y };
}
// Two reusable image buffers only. Segment bounds restrict work to the brush footprint.
// The maximum coverage within a stroke prevents opacity buildup at self intersections.
export function strokeCoverage(stroke: BrushStroke, width: number, height: number, aspect = width / height): Float32Array {
  const coverage = new Float32Array(width * height);
  const sourceW = aspect, sourceH = 1, radius = stroke.radius * Math.min(sourceW, sourceH);
  for (let i = 0; i < Math.max(1, stroke.points.length - 1); i++) {
    const a = stroke.points[i]!, b = stroke.points[Math.min(i + 1, stroke.points.length - 1)]!;
    const ax = a[0] * sourceW, ay = a[1], bx = b[0] * sourceW, by = b[1];
    const vx = bx - ax, vy = by - ay, length2 = vx * vx + vy * vy;
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - radius) / sourceW * width));
    const x1 = Math.min(width - 1, Math.ceil((Math.max(ax, bx) + radius) / sourceW * width));
    const y0 = Math.max(0, Math.floor((Math.min(ay, by) - radius) * height));
    const y1 = Math.min(height - 1, Math.ceil((Math.max(ay, by) + radius) * height));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = (x + .5) / width * sourceW, py = (y + .5) / height;
      const t = length2 === 0 ? 0 : clamp(((px - ax) * vx + (py - ay) * vy) / length2);
      const d = Math.hypot(px - ax - t * vx, py - ay - t * vy);
      const w = stroke.hardness === 1 ? (d <= radius ? 1 : 0) : clamp((1 - d / radius) / (1 - stroke.hardness));
      const index = y * width + x;
      if (w > coverage[index]!) coverage[index] = w;
    }
  }
  return coverage;
}
export function applyStroke(weights: Float32Array, stroke: BrushStroke, width: number, height: number, aspect = width / height): void {
  const coverage = strokeCoverage(stroke, width, height, aspect);
  for (let i = 0; i < weights.length; i++) {
    const a = coverage[i]! * stroke.opacity;
    weights[i] = stroke.mode === "ADD" ? weights[i]! + (1 - weights[i]!) * a : weights[i]! * (1 - a);
  }
}
export function brushWeights(mask: BrushMask, width: number, height: number, aspect = width / height): Float32Array {
  const weights = new Float32Array(width * height);
  for (const stroke of mask.strokes) applyStroke(weights, stroke, width, height, aspect);
  if (mask.inverted) for (let i = 0; i < weights.length; i++) weights[i] = 1 - weights[i]!;
  return weights;
}
