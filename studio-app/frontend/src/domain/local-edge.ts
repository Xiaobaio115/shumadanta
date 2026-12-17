import type { PolygonMask } from "../api/types";
import { polygonV2Error, type PolygonPoint, type PolygonRing } from "./polygon-geometry";
import type { EdgeMap } from "./smart-selection";

// Image coordinates are defined on pixel edges. Bilinear samples live at centers.
function sample({ width, height, luminance }: EdgeMap, x: number, y: number) {
  x -= .5; y -= .5;
  const i = Math.floor(x), j = Math.floor(y);
  if (i < 0 || i + 1 >= width || j < 0 || j + 1 >= height) return NaN;
  const a = j * width + i, b = a + width, dx = x - i, dy = y - j;
  return (luminance![a] * (1 - dx) + luminance![a + 1] * dx) * (1 - dy)
    + (luminance![b] * (1 - dx) + luminance![b + 1] * dx) * dy;
}

function fitVertex(map: EdgeMap, ring: PolygonRing, index: number) {
  const { width, height } = map;
  const [cx, cy] = ring[index], x = cx * width, y = cy * height;
  const [ax, ay] = ring[(index + ring.length - 1) % ring.length];
  const [bx, by] = ring[(index + 1) % ring.length];
  const ux = x - ax * width, uy = y - ay * height, vx = bx * width - x, vy = by * height - y;
  const u = Math.hypot(ux, uy), v = Math.hypot(vx, vy);
  const size = Math.min(u, v);
  // Leave corners and tiny details alone. Fit in pixels, including on panoramas.
  if (size < 7 || (ux * vx + uy * vy) / (u * v) < .75) return;
  const dx = ux / u + vx / v, dy = uy / u + vy / v, length = Math.hypot(dx, dy);
  const tx = dx / length, ty = dy / length;
  const span = Math.min(8, Math.floor(size * .45));
  const radius = Math.min(6, Math.floor(size * .3));
  const scores: number[] = [];
  // Average signed normal contrast along the tangent. Wood grain and isolated
  // highlights should not outweigh a continuous boundary of a single polarity.
  for (let k = -2 * radius; k <= 2 * radius; k++) {
    let sum = 0, absolute = 0, votes = 0;
    for (let j = -span; j <= span; j++) {
      const px = x + tx * j + ty * k / 2, py = y + ty * j - tx * k / 2;
      const delta = sample(map, px + ty, py - tx) - sample(map, px - ty, py + tx);
      if (!Number.isFinite(delta)) return;
      sum += delta; absolute += Math.abs(delta);
      if (Math.abs(delta) >= .035) votes += Math.sign(delta);
    }
    const count = span * 2 + 1;
    scores.push(Math.abs(votes) >= count * .5 && Math.abs(sum) >= .65 * absolute ? sum / count : 0);
  }
  const peaks = scores.map(Math.abs);
  const peak = Math.max(...peaks), i = peaks.indexOf(peak);
  if (peak < .065 || !i || i === peaks.length - 1) return;
  // Two similarly strong, distinct boundaries are ambiguous. Never guess a side.
  if (peaks.some((p, j) => Math.abs(j - i) >= 5 && p > peak * .85)) return;
  const left = peaks[i - 1], right = peaks[i + 1];
  // A hard step can produce a flat peak. Center it instead of favouring one winding.
  const end = peaks.lastIndexOf(peak);
  if (end === peaks.length - 1 || peaks.slice(i, end).some(p => p !== peak)) return;
  const subpixel = end > i ? (end - i) / 2 : .5 * (right - left) / (2 * peak - left - right);
  const offset = (i + subpixel) / 2 - radius;
  const point: PolygonPoint = [cx + ty * offset / width, cy - tx * offset / height];
  return { point, offset, sign: Math.sign(scores[i]) };
}

type Fit = { points: PolygonRing; changed: number } | { message: string };
export function fitLocalEdge(map: EdgeMap, mask: PolygonMask, index: number): Fit {
  const ring = mask.points, holes = mask.version === 2 ? mask.holes : [];
  if (!map.luminance || map.luminance.length !== map.width * map.height || !Number.isInteger(index)
      || index < 0 || index >= ring.length || polygonV2Error(ring, holes))
    return { message: "无法读取边缘或轮廓无效，保留原选区。" };
  const center = fitVertex(map, ring, index);
  if (!center) return { message: "此处没有清晰、连续的边缘。请换一个点或手动拖动。" };
  const points = ring.slice();
  let changed = 0;
  for (const j of [index, (index + ring.length - 1) % ring.length, (index + 1) % ring.length]) {
    const fit = j === index ? center : fitVertex(map, ring, j);
    if (!fit || fit.sign !== center.sign || Math.abs(fit.offset) < .35 || Math.abs(fit.offset - center.offset) > 4) continue;
    if (j !== index && Math.hypot((ring[index][0] - ring[j][0]) * map.width,
      (ring[index][1] - ring[j][1]) * map.height) > 64) continue;
    points[j] = fit.point;
    changed++;
  }
  if (!changed) return { message: "附近顶点已贴近边缘，选区保持不变。" };
  if (polygonV2Error(points, holes)) return { message: "贴边会使轮廓相交或碰到孔洞，已保留原选区。" };
  return { points, changed };
}
