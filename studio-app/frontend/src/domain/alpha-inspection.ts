import type { AlphaInspection } from "../stores/canvas-view";

// Match Worker SOLID compositing: decode sRGB, blend light, then encode sRGB.
// The overlay and matte are mask diagnostics; their colours remain unchanged.
const linear = Float64Array.from({ length: 256 }, (_, value) => {
  const v = value / 255;
  return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
});
function effectiveOpacity(weight: number, sourceAlpha: number, inverted: boolean) {
  return (inverted ? 1 - weight : weight) * sourceAlpha / 255;
}
const backgrounds = { "on-white": 255, "on-gray": 128, "on-black": 0 } as const;
function encode(value: number): number {
  return Math.round(255 * (value <= .0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - .055));
}

/** Writes into the caller's ImageData; neither the source nor mask is modified.
 * This is a view of the loaded guide, not a substitute for full-resolution alpha.
 */
export function writeAlphaInspection(
  output: Uint8ClampedArray, source: Uint8ClampedArray, weights: Float32Array,
  inverted: boolean, view: AlphaInspection,
): void {
  const background = view === "overlay" || view === "matte" || view === "partial" ? undefined : backgrounds[view];
  const backgroundLinear = background === undefined ? 0 : linear[background]!;
  for (let i = 0; i < weights.length; i++) {
    const p = i * 4;
    const opacity = effectiveOpacity(weights[i]!, source[p + 3]!, inverted);
    if (view === "matte" || view === "partial") {
      const level = Math.round(opacity * 255);
      if (view === "partial" && level > 0 && level < 255) {
        output[p] = 255; output[p + 1] = 139; output[p + 2] = 32;
      } else output[p] = output[p + 1] = output[p + 2] = level;
      output[p + 3] = 255;
    } else if (background !== undefined) {
      for (let c = 0; c < 3; c++) {
        // Endpoints also avoid a round trip and keep hidden RGB invisible.
        output[p + c] = opacity <= 0 ? background : opacity >= 1 ? source[p + c]!
          : encode(linear[source[p + c]!]! * opacity + backgroundLinear * (1 - opacity));
      }
      output[p + 3] = 255;
    } else {
      output[p] = 255; output[p + 1] = 167; output[p + 2] = 79;
      output[p + 3] = Math.round(opacity * 112);
    }
  }
}

// Keep the grid used by the last paint, including the cropped fine viewport.
// Pointer movement must not trigger a canvas readback or a segmentation request.
export interface AlphaGrid {
  source: Uint8ClampedArray;
  weights: Float32Array;
  width: number;
  height: number;
  inverted: boolean;
  rect?: { left: number; top: number; right: number; bottom: number };
}
export function sampleAlpha(grid: AlphaGrid | null, x: number, y: number): number | null {
  if (!grid || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return null;
  const { source, weights, width, height, inverted, rect } = grid;
  if (width < 1 || height < 1 || width * height !== weights.length || source.length !== 4 * weights.length) return null;
  if (rect) {
    const { left, top, right, bottom } = rect;
    if (!(right > left && bottom > top) || x < left || y < top ||
        (right < 1 && x >= right) || (bottom < 1 && y >= bottom)) return null;
    x = (x - left) / (right - left);
    y = (y - top) / (bottom - top);
  }
  const i = Math.min(height - 1, Math.floor(y * height)) * width + Math.min(width - 1, Math.floor(x * width));
  const weight = weights[i]!;
  return effectiveOpacity(weight, source[4 * i + 3]!, inverted);
}

export interface ProbePoint { x: number; y: number }
export interface ProbeBox { left: number; top: number; right: number; bottom: number }
export function probeBox(a: ProbePoint, b: ProbePoint): ProbeBox | null {
  if (![a.x, a.y, b.x, b.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)
      || a.x === b.x || a.y === b.y) return null;
  return { left: Math.min(a.x,b.x), top: Math.min(a.y,b.y), right: Math.max(a.x,b.x), bottom: Math.max(a.y,b.y) };
}

// Count preview cell centres inside [left,right) x [top,bottom). Never silently
// report a partial count for a box that extends beyond the fine viewport.
export function inspectRegion(grid: AlphaGrid | null, box: ProbeBox) {
  if (!grid || ![box.left, box.top, box.right, box.bottom].every(Number.isFinite)
      || !(box.left < box.right && box.top < box.bottom)) return null;
  const { source, weights, width, height, inverted } = grid;
  const { left, top, right, bottom } = grid.rect ?? {left:0, top:0, right:1, bottom:1};
  if (!(right > left && bottom > top) || box.left < left || box.top < top || box.right > right || box.bottom > bottom
      || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
      || width * height !== weights.length || source.length !== weights.length * 4) return null;
  const x = (v: number) => Math.ceil((v - left) / (right - left) * width - .5);
  const y = (v: number) => Math.ceil((v - top) / (bottom - top) * height - .5);
  const x0 = x(box.left), x1 = x(box.right), y0 = y(box.top), y1 = y(box.bottom);
  let nonzero = 0, partial = 0;
  for (let row = y0; row < y1; row++) {
    for (let i = row * width + x0, end = row * width + x1; i < end; i++) {
      const w = weights[i]!;
      const level = Math.round(effectiveOpacity(w, source[4 * i + 3]!, inverted) * 255);
      if (level > 0) { nonzero++; if (level < 255) partial++; }
    }
  }
  return { samples: (x1 - x0) * (y1 - y0), nonzero, partial };
}
