/** Local, CPU-only edge snapping for the lasso selection tool.
 *
 *  The preview is downscaled once, a Sobel gradient map is cached for the
 *  current image URL, and every pointer sample snaps to the strongest nearby
 *  edge. This is deterministic image processing on the user's own machine: no
 *  uploaded pixels, no segmentation model and no generated content.
 */
export interface EdgeMap {
  width: number;
  height: number;
  magnitude: Float32Array;
  luminance?: Float32Array;
}

export const EDGE_MAP_MAX_EDGE = 900;
export const MIN_POLYGON_AREA = 1e-6;

/** How far the pointer may travel and still count as a click instead of a drag. */
export const CLICK_GESTURE_LIMIT = 0.015;

/** A real drag is a deliberate closed loop, so release closes the polygon.
 *  A click only places one vertex, which keeps click-to-click polygons usable. */
export function closesOnRelease(travelled: number, autoClose: boolean): boolean {
  return autoClose || travelled > CLICK_GESTURE_LIMIT;
}

/** Photo coordinates live in [0,1], but returning to a handle is a screen-space gesture. */
export function atLassoStart(
  point: { x: number; y: number }, start: [number, number],
  frame: { width: number; height: number }, input: "click" | "drag",
): boolean {
  const dx = (point.x - start[0]) * frame.width;
  const dy = (point.y - start[1]) * frame.height;
  return Math.hypot(dx, dy) <= (input === "click" ? 5 : 3);
}

export function buildEdgeMap(pixels: Uint8ClampedArray, width: number, height: number): EdgeMap {
  const luminance = new Float32Array(width * height);
  for (let i = 0, p = 0; i < luminance.length; i++, p += 4)
    luminance[i] = (pixels[p]! * 0.2126 + pixels[p + 1]! * 0.7152 + pixels[p + 2]! * 0.0722) / 255;
  const magnitude = new Float32Array(width * height);
  const at = (x: number, y: number) => luminance[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))]!;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const tl = at(x - 1, y - 1), t = at(x, y - 1), tr = at(x + 1, y - 1);
      const l = at(x - 1, y), r = at(x + 1, y);
      const bl = at(x - 1, y + 1), b = at(x, y + 1), br = at(x + 1, y + 1);
      const gx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const gy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      magnitude[y * width + x] = Math.min(1, Math.hypot(gx, gy) / 4);
    }
  }
  return { width, height, magnitude, luminance };
}

/** Strongest edge near a point, biased towards the pointer by a Gaussian. */
export function snapPoint(map: EdgeMap, point: { x: number; y: number }, radius: number, strength = 1): { x: number; y: number } {
  if (radius <= 0) return point;
  const cx = point.x * map.width, cy = point.y * map.height;
  // The UI advertises a percentage of the short edge, so the search window must
  // be the same pixel radius on both axes; otherwise wide images search much
  // further horizontally than vertically.
  const radiusPx = Math.max(1, Math.round(radius * Math.min(map.width, map.height)));
  const rx = radiusPx, ry = radiusPx;
  const sigma = Math.max(1, (rx + ry) / 4);
  let bestScore = 0, bestX = cx, bestY = cy, bestMagnitude = 0;
  for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(map.height - 1, Math.ceil(cy + ry)); y++) {
    for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(map.width - 1, Math.ceil(cx + rx)); x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      const magnitude = map.magnitude[y * map.width + x]!;
      if (magnitude <= 0.04) continue;
      const score = magnitude * Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
      if (score > bestScore) { bestScore = score; bestX = x + 0.5; bestY = y + 0.5; bestMagnitude = magnitude; }
    }
  }
  if (bestMagnitude < 0.05 + (1 - strength) * 0.25) return { x: point.x, y: point.y };
  return { x: clamp01(bestX / map.width), y: clamp01(bestY / map.height) };
}

export const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** Perpendicular distance from a point to a segment, in normalized units. */
function segmentDistance(p: [number, number], a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function simplifyStep(points: [number, number][], epsilon: number): [number, number][] {
  if (points.length < 3) return points.slice();
  const first = points[0]!, last = points[points.length - 1]!;
  let index = 0, distance = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const d = segmentDistance(points[i]!, first, last);
    if (d > distance) { distance = d; index = i; }
  }
  if (distance <= epsilon) return [first, last];
  const left = simplifyStep(points.slice(0, index + 1), epsilon);
  const right = simplifyStep(points.slice(index), epsilon);
  return [...left.slice(0, -1), ...right];
}

/** Reduce a freehand path to at most `maxPoints` meaningful vertices. */
export function simplifyPath(points: [number, number][], maxPoints = 256): [number, number][] {
  if (points.length <= 3) return points.slice();
  let epsilon = 0.0015;
  let result = simplifyStep(points, epsilon);
  while (result.length > maxPoints && epsilon < 0.2) {
    epsilon *= 1.6;
    result = simplifyStep(points, epsilon);
  }
  return result.length > maxPoints ? result.slice(0, maxPoints) : result;
}

export function polygonArea(points: [number, number][]): number {
  let twice = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    twice += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(twice) / 2;
}

export function polygonCentroid(points: [number, number][]): [number, number] {
  if (!points.length) return [0.5, 0.5];
  const sum = points.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1]] as [number, number], [0, 0]);
  return [sum[0] / points.length, sum[1] / points.length];
}

/** Translate every vertex, keeping the whole selection inside the image. */
export function movePolygon(points: [number, number][], dx: number, dy: number): [number, number][] {
  const minX = Math.min(...points.map(p => p[0])), maxX = Math.max(...points.map(p => p[0]));
  const minY = Math.min(...points.map(p => p[1])), maxY = Math.max(...points.map(p => p[1]));
  const sx = Math.max(-minX, Math.min(1 - maxX, dx));
  const sy = Math.max(-minY, Math.min(1 - maxY, dy));
  return points.map(p => [clamp01(p[0] + sx), clamp01(p[1] + sy)] as [number, number]);
}

/** Valid closed selection for saving; returns an empty string when usable. */
export function polygonError(points: [number, number][]): string {
  if (points.length < 3) return "至少需要3个顶点才能闭合选区。";
  if (points.length > 256) return "选区顶点过多，请简化后再保存。";
  if (points.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || p[0] < 0 || p[0] > 1 || p[1] < 0 || p[1] > 1)) return "选区顶点须在照片范围内。";
  return polygonArea(points) < MIN_POLYGON_AREA ? "选区面积过小，请圈出更大范围。" : "";
}
