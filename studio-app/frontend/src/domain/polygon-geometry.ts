import type { PolygonMask } from "../api/types";
import { MIN_POLYGON_AREA, polygonArea } from "./smart-selection";

export type PolygonPoint = [number, number];
export type PolygonRing = PolygonPoint[];
export const POLYGON_LIMITS = { holes: 16, ringPoints: 256, totalPoints: 1024 } as const;
const EPSILON = 1e-12;
const copyRing = (ring: PolygonRing): PolygonRing => ring.map(([x, y]) => [x, y]);
const cross = (a: PolygonPoint, b: PolygonPoint, c: PolygonPoint) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const onSegment = (p: PolygonPoint, a: PolygonPoint, b: PolygonPoint) =>
  Math.abs(cross(a, b, p)) <= EPSILON &&
  p[0] >= Math.min(a[0], b[0]) - EPSILON && p[0] <= Math.max(a[0], b[0]) + EPSILON &&
  p[1] >= Math.min(a[1], b[1]) - EPSILON && p[1] <= Math.max(a[1], b[1]) + EPSILON;
function touches(a: PolygonPoint, b: PolygonPoint, c: PolygonPoint, d: PolygonPoint): boolean {
  const abC = cross(a, b, c), abD = cross(a, b, d), cdA = cross(c, d, a), cdB = cross(c, d, b);
  const opposite = (x: number, y: number) => (x > EPSILON && y < -EPSILON) || (x < -EPSILON && y > EPSILON);
  return (opposite(abC, abD) && opposite(cdA, cdB)) ||
    onSegment(c, a, b) || onSegment(d, a, b) || onSegment(a, c, d) || onSegment(b, c, d);
}
function ringsTouch(a: PolygonRing, b: PolygonRing): boolean {
  return a.some((p, i) => b.some((q, j) => touches(p, a[(i + 1) % a.length]!, q, b[(j + 1) % b.length]!)));
}
/** Boundary is excluded: touching rings are never valid v2 geometry. */
export function strictlyInside(point: PolygonPoint, ring: PolygonRing): boolean {
  let inside = false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
    if (onSegment(point, a, b)) return false;
    if ((a[1] > point[1]) !== (b[1] > point[1]) &&
        point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
function ringError(value: unknown): string {
  if (!Array.isArray(value) || value.length < 3 || value.length > POLYGON_LIMITS.ringPoints)
    return "每个选区轮廓须有3–256个顶点。";
  if (value.some(p => !Array.isArray(p) || p.length !== 2 || p.some(n => typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 1)))
    return "选区顶点须为照片范围内的有限坐标。";
  const ring = value as PolygonRing;
  if (polygonArea(ring) < MIN_POLYGON_AREA) return "选区轮廓面积过小，请圈出更大范围。";
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!, c = ring[(i + 2) % ring.length]!;
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= EPSILON)
      return "选区轮廓不能有重复顶点或退化边。";
    // Adjacent edges may share endpoints, but cannot double back over each other.
    if (Math.abs(cross(a, b, c)) <= EPSILON &&
        (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0)
      return "选区轮廓不能自交或重叠。";
    for (let j = i + 1; j < ring.length; j++) {
      if (j === i + 1 || (i === 0 && j === ring.length - 1)) continue;
      if (touches(a, b, ring[j]!, ring[(j + 1) % ring.length]!)) return "选区轮廓不能自交或接触。";
    }
  }
  return "";
}
/** Strict checks only for POLYGON v2; keep the historical v1 validator unchanged. */
export function polygonV2Error(points: unknown, holes: unknown): string {
  if (!Array.isArray(holes) || holes.length > POLYGON_LIMITS.holes) return "选区最多保留16个内部空洞。";
  const rings = [points, ...holes];
  if (rings.some(r => !Array.isArray(r))) return "选区轮廓格式无效。";
  if ((rings as unknown[][]).reduce((n, r) => n + r.length, 0) > POLYGON_LIMITS.totalPoints)
    return "选区内外轮廓总计最多1024个顶点。";
  for (const ring of rings) { const problem = ringError(ring); if (problem) return problem; }
  const outer = points as PolygonRing, inner = holes as PolygonRing[];
  for (let i = 0; i < inner.length; i++) {
    const hole = inner[i]!;
    if (!strictlyInside(hole[0]!, outer) || ringsTouch(outer, hole))
      return "空洞必须严格位于外轮廓内部，不能接触或穿过外轮廓。";
    for (let j = 0; j < i; j++) {
      const other = inner[j]!;
      if (ringsTouch(hole, other) || strictlyInside(hole[0]!, other) || strictlyInside(other[0]!, hole))
        return "空洞之间不能接触、交叉、重叠或嵌套。";
    }
  }
  return "";
}
/** Omitting holes preserves them; editing an existing v2 mask never downgrades it. */
export function withPolygonContours(mask: PolygonMask, points: PolygonRing, holes?: PolygonRing[]): PolygonMask {
  const inner = holes ?? (mask.version === 2 ? mask.holes : []);
  if (mask.version === 2 || inner.length) return { ...mask, version: 2, points: copyRing(points), holes: inner.map(copyRing) };
  return { ...mask, version: 1, points: copyRing(points) };
}
export function movePolygonMask(mask: PolygonMask, dx: number, dy: number): PolygonMask {
  const all = [mask.points, ...(mask.version === 2 ? mask.holes : [])].flat();
  if (!all.length || !Number.isFinite(dx) || !Number.isFinite(dy)) return withPolygonContours(mask, mask.points);
  const sx = Math.max(-Math.min(...all.map(p => p[0])), Math.min(1 - Math.max(...all.map(p => p[0])), dx));
  const sy = Math.max(-Math.min(...all.map(p => p[1])), Math.min(1 - Math.max(...all.map(p => p[1])), dy));
  const translate = (ring: PolygonRing): PolygonRing => ring.map(([x, y]) => [x + sx, y + sy]);
  return withPolygonContours(mask, translate(mask.points), mask.version === 2 ? mask.holes.map(translate) : undefined);
}
export function polygonRingPath(ring: PolygonRing): string {
  return ring.length < 3 ? "" : "M" + ring.map(p => (p[0] * 1000) + "," + (p[1] * 1000)).join("L") + "Z";
}
/** Consumers must use fill-rule=evenodd (including layer thumbnails and inversion). */
export function polygonMaskPath(mask: PolygonMask): string {
  if (mask.points.length < 3) return "";
  return (mask.inverted ? "M0,0H1000V1000H0Z" : "") +
    [mask.points, ...(mask.version === 2 ? mask.holes : [])].map(polygonRingPath).join("");
}
