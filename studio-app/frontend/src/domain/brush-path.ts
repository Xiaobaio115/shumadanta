import type { BrushStroke } from "../api/types";

type Point = BrushStroke["points"][number];
/** Remove only redundant samples on the same forward straight segment.
 * Corners and reversals remain; this is not curve smoothing or radius-based fitting.
 * The tiny tolerance only covers arithmetic on normalized pointer coordinates.
 */
export function appendBrushSample(points: Point[], point: Point): Point[] {
  const last = points.at(-1);
  if (!last) return [point];
  if (last[0] === point[0] && last[1] === point[1]) return points;
  if (points.length < 2) return [...points, point];
  const a = points[points.length - 2]!;
  const dx = point[0] - a[0], dy = point[1] - a[1];
  const bx = last[0] - a[0], by = last[1] - a[1];
  const length2 = dx * dx + dy * dy;
  const projection = bx * dx + by * dy;
  const cross = bx * dy - by * dx;
  const tolerance = 32 * Number.EPSILON * Math.sqrt(length2);
  if (length2 > 0 && projection >= 0 && projection <= length2 && Math.abs(cross) <= tolerance) {
    return [...points.slice(0, -1), point];
  }
  return [...points, point];
}
