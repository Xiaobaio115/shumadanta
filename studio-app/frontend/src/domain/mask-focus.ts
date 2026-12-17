import type { ManualMask, PolygonMask } from "../api/types";

type Size = { width: number; height: number };
export type MaskBounds = { left: number; top: number; right: number; bottom: number };

// Frame the editable shape even when the effect is inverted. The two handles
// of a linear gradient may share an axis or be drawn in reverse order.
export function shapeBounds(mask: ManualMask | PolygonMask): MaskBounds | null {
  if (mask.kind !== "POLYGON") return {
    left: Math.min(mask.x1, mask.x2), right: Math.max(mask.x1, mask.x2),
    top: Math.min(mask.y1, mask.y2), bottom: Math.max(mask.y1, mask.y2),
  };
  if (!mask.points.length) return null;
  let left = 1, top = 1, right = 0, bottom = 0;
  for (const [x, y] of mask.points) {
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  return { left, top, right, bottom };
}

// Use the committed full preview grid, never the fine viewport or pending
// stroke. Ignore low confidence haze where there is a stronger subject.
export function rasterBounds(weights: Float32Array, width: number, height: number, source?: Uint8ClampedArray): MaskBounds | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      weights.length !== width * height || (source && source.length !== weights.length * 4)) return null;
  const coverage = (i: number) => weights[i]! * (source ? source[4 * i + 3]! / 255 : 1);
  let peak = 0;
  for (let i = 0; i < weights.length; i++) peak = Math.max(peak, coverage(i));
  if (!(peak > 0)) return null;
  const threshold = source ? peak * .1 : 0;
  let left = width, top = height, right = 0, bottom = 0;
  for (let i = 0; i < weights.length; i++) {
    if (coverage(i) <= threshold) continue;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x); right = Math.max(right, x + 1);
    top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
  }
  return { left: left / width, top: top / height, right: right / width, bottom: bottom / height };
}

// Layout uses CSS pixels, the zoom field counts device pixels per preview pixel.
export function maskViewport(bounds: MaskBounds | null, image: Size, stage: Size, density: number) {
  if (!bounds || ![image.width, image.height, stage.width, stage.height, density].every(n => Number.isFinite(n) && n > 0)) return null;
  const { left, right, top, bottom } = bounds;
  if (!(left >= 0 && left <= right && right <= 1 && top >= 0 && top <= bottom && bottom <= 1)) return null;
  const width = (right - left) * image.width, height = (bottom - top) * image.height;
  if (!width && !height) return null;
  const fit = Math.min((stage.width - 28) / image.width, (stage.height - 38) / image.height);
  if (fit <= 0) return null;
  const target = Math.min((stage.width - 28) * .8 / width, (stage.height - 38) * .8 / height);
  // Never shrink below fit. Keep room for handles and respect the zoom ceiling.
  const scale = Math.min(30 / density, Math.max(fit, target));
  return { fixedScale: scale * density, pan: {
    x: (.5 - (left + right) / 2) * image.width * scale,
    y: (.5 - (top + bottom) / 2) * image.height * scale,
  } };
}
