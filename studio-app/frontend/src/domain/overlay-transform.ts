import type { Overlay, Recipe } from "../api/types";
export type OverlayHandle = "move" | "scale-se" | "rotate";
export interface Point { x: number; y: number }
export interface ImageRect { left: number; top: number; width: number; height: number }
export type OverlayTransform = Pick<Overlay, "x" | "y" | "size" | "rotation">;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
export const framingKey = (recipe: Recipe) => JSON.stringify(recipe.framing);
// A matching aspect ratio alone cannot prove that a crop/flip/rotation has rendered.
export const compositionReady = (recipe: Recipe, rendered: string | null, loadedUrl: string, previewUrl: string) => !!previewUrl && loadedUrl === previewUrl && rendered === framingKey(recipe);
export function overlayBox(layer: Overlay, image: { width: number; height: number }) {
  const width = layer.size * Math.min(image.width, image.height);
  return { x: layer.x * image.width, y: layer.y * image.height, width, height: width * (layer.kind === "TEXT" ? .4 : 1) };
}
export function transformOverlay(layer: Overlay, handle: OverlayHandle, start: Point, end: Point, rect: ImageRect): OverlayTransform {
  const initial = { x: layer.x, y: layer.y, size: layer.size, rotation: layer.rotation };
  if (![rect.left, rect.top, rect.width, rect.height, start.x, start.y, end.x, end.y].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) return initial;
  if (handle === "move") return { ...initial, x: clamp(layer.x + (end.x - start.x) / rect.width, 0, 1), y: clamp(layer.y + (end.y - start.y) / rect.height, 0, 1) };
  const cx = rect.left + layer.x * rect.width, cy = rect.top + layer.y * rect.height;
  const sx = start.x - cx, sy = start.y - cy, ex = end.x - cx, ey = end.y - cy;
  if (handle === "rotate") {
    if (Math.hypot(ex, ey) < 1 || Math.hypot(sx, sy) < 1) return initial;
    const degrees = layer.rotation + (Math.atan2(ey, ex) - Math.atan2(sy, sx)) * 180 / Math.PI;
    return { ...initial, rotation: ((degrees + 180) % 360 + 360) % 360 - 180 };
  }
  // Project onto the starting corner diagonal. Crossing the center clamps at 5%.
  const denominator = sx * sx + sy * sy;
  return denominator < 1 ? initial : { ...initial, size: clamp(layer.size * (sx * ex + sy * ey) / denominator, .05, 1) };
}
export function inputFocused(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return !!element?.closest?.('input,select,textarea,dialog,[contenteditable]:not([contenteditable="false"]),[role="textbox"]');
}
