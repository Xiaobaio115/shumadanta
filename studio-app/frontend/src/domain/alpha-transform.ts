import type { AlphaMask, BrushStroke } from "../api/types";
import type { MaskPoint } from "./masks";
const bounded = (n: number) => Math.max(-1, Math.min(1, n));
export function moveAlpha(mask: AlphaMask, start: MaskPoint, end: MaskPoint): AlphaMask {
  const dx = end.x - start.x, dy = end.y - start.y;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return mask;
  const offsetX = bounded((mask.offsetX ?? 0) + dx), offsetY = bounded((mask.offsetY ?? 0) + dy);
  if (offsetX === (mask.offsetX ?? 0) && offsetY === (mask.offsetY ?? 0)) return mask;
  return { ...mask, version: mask.version === 4 ? 4 : 3, offsetX, offsetY, strokes: mask.strokes ?? [] };
}
export function alphaStroke(mask: AlphaMask, stroke: BrushStroke, direction: 1 | -1, aspect = 1): BrushStroke {
  if (mask.version !== 4) return { ...stroke, points: stroke.points.map(([x, y]) => [x + direction * (mask.offsetX ?? 0), y + direction * (mask.offsetY ?? 0)]) };
  const angle = mask.rotation! * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle), scale = mask.scale!;
  const ox = mask.offsetX!, oy = mask.offsetY!;
  return { ...stroke, radius: stroke.radius * (direction === 1 ? scale : 1 / scale), points: stroke.points.map(([x,y]) => {
    if (direction === 1) { const px = (x-.5)*aspect, py = y-.5; return [.5+ox+scale*(c*px-s*py)/aspect, .5+oy+scale*(s*px+c*py)]; }
    const px = (x-.5-ox)*aspect/scale, py = (y-.5-oy)/scale;
    return [.5+(c*px+s*py)/aspect, .5-s*px+c*py];
  }) };
}
export function affineAlpha(mask: AlphaMask, scale: number, rotation: number): AlphaMask {
  if (!Number.isFinite(scale) || !Number.isFinite(rotation) || scale < .25 || scale > 4 || rotation < -180 || rotation > 180) return mask;
  if (scale === (mask.scale ?? 1) && rotation === (mask.rotation ?? 0)) return mask;
  return { ...mask, version: 4, scale, rotation, offsetX: mask.offsetX ?? 0, offsetY: mask.offsetY ?? 0, strokes: mask.strokes ?? [] };
}
/** Source-normalized viewport and its output grid; only visible pixels are allocated. */
export interface AlphaViewport {
  x: number; y: number; width: number; height: number;
  outputWidth: number; outputHeight: number;
}
/** Display-only resampling from an immutable neutral seed; EXIF-normalized source aspect. */
export function transformedAlpha(seed: Float32Array, width: number, height: number, mask: AlphaMask, aspect = width/height, viewport?: AlphaViewport): Float32Array {
  const scale = mask.scale ?? 1, angle = (mask.rotation ?? 0)*Math.PI/180, c = Math.cos(angle), s = Math.sin(angle);
  if (!viewport && scale === 1 && !angle) return translatedAlpha(seed, width, height, mask.offsetX ?? 0, mask.offsetY ?? 0);
  const outputWidth = viewport?.outputWidth ?? width, outputHeight = viewport?.outputHeight ?? height;
  const result = new Float32Array(outputWidth * outputHeight);
  for (let y=0; y<outputHeight; y++) for (let x=0; x<outputWidth; x++) {
    const u = (viewport?.x ?? 0) + (x+.5)/outputWidth*(viewport?.width ?? 1);
    const v = (viewport?.y ?? 0) + (y+.5)/outputHeight*(viewport?.height ?? 1);
    const px = (u-.5-(mask.offsetX ?? 0))*aspect/scale, py = (v-.5-(mask.offsetY ?? 0))/scale;
    const boundary = (v: number) => Math.abs(v) < 1e-12 ? 0 : Math.abs(v-1) < 1e-12 ? 1 : v;
    const sx = boundary(.5+(c*px+s*py)/aspect)*width-.5, sy = boundary(.5-s*px+c*py)*height-.5;
    if (sx < -.5 || sx >= width-.5 || sy < -.5 || sy >= height-.5) continue;
    const x0 = Math.max(0, Math.min(width-1, Math.floor(sx))), y0 = Math.max(0, Math.min(height-1, Math.floor(sy)));
    const x1 = Math.min(width-1, x0+1), y1 = Math.min(height-1, y0+1), fx = Math.max(0, Math.min(1,sx-x0)), fy = Math.max(0,Math.min(1,sy-y0));
    result[y*outputWidth+x] = (seed[y0*width+x0]!*(1-fx)+seed[y0*width+x1]!*fx)*(1-fy)+(seed[y1*width+x0]!*(1-fx)+seed[y1*width+x1]!*fx)*fy;
  }
  return result;
}
/** Same source-frame clipping and bilinear sampling as the tiled worker. */
export function translatedAlpha(seed: Float32Array, width: number, height: number, dx: number, dy: number): Float32Array {
  if (!dx && !dy) return seed.slice();
  const result = new Float32Array(seed.length);
  for (let y = 0; y < height; y++) {
    const sy = y - dy * height;
    if (sy < -.5 || sy >= height - .5) continue;
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(sy))), y1 = Math.min(height - 1, y0 + 1), fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < width; x++) {
      const sx = x - dx * width;
      if (sx < -.5 || sx >= width - .5) continue;
      const x0 = Math.max(0, Math.min(width - 1, Math.floor(sx))), x1 = Math.min(width - 1, x0 + 1), fx = Math.max(0, Math.min(1, sx - x0));
      result[y * width + x] = (seed[y0 * width + x0]! * (1-fx) + seed[y0 * width + x1]! * fx) * (1-fy)
        + (seed[y1 * width + x0]! * (1-fx) + seed[y1 * width + x1]! * fx) * fy;
    }
  }
  return result;
}
