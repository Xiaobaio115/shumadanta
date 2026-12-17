import type { LocalRetouch, Photo, Recipe } from "../api/types";
import { clone } from "./recipe";
import { sourceDimensions } from "./reshape";
import { defaultSkinRange } from "./skin-range";
import { framedSize } from "./super-resolution";

// The Worker reads a source pixel before geometry, then crops, rotates and flips.
// A liquify deformation cannot be inverted from the framing metadata alone.
export function skinFocus(photo: Pick<Photo, "width" | "height" | "orientation">, draft: Recipe, layer: LocalRetouch) {
  const frame = framedSize(photo, draft);
  if (!frame) return null;
  const { width, height } = sourceDimensions(photo, frame);
  const { crop, rotateQuarterTurns: turns, flipX, flipY } = draft.framing;
  const mask = layer.mask, range = layer.params.skinRange;
  const sample = range?.enabled ? range : defaultSkinRange(mask);
  let sx = sample.sampleX, sy = sample.sampleY;
  if (!range?.enabled && mask.kind === "BRUSH") {
    const stroke = mask.strokes.slice().reverse().find(s => s.mode === "ADD" && s.opacity > 0 && s.points.length);
    if (!stroke) return null;
    [sx, sy] = stroke.points[Math.floor(stroke.points.length / 2)]!;
  }
  if (!range?.enabled && mask.kind === "ALPHA") return null;
  if (![sx, sy].every(t => t >= 0 && t <= 1)) return null;
  const axis = (t: number, start: number, length: number, span: number) =>
    (Math.min(length - 1, Math.floor(t * length)) - Math.min(length - 1, Math.floor(start * length)) + .5) / span;
  let x = axis(sx, crop.x, width, turns % 2 ? frame.height : frame.width);
  let y = axis(sy, crop.y, height, turns % 2 ? frame.width : frame.height);
  if (x < 0 || y < 0 || x > 1 || y > 1) return null;
  for (let i = 0; i < turns; i++) [x, y] = [1 - y, x];
  return { x: flipX ? 1 - x : x, y: flipY ? 1 - y : y };
}

export function skinRecipe(draft: Recipe, id: string, bypass: boolean) {
  const recipe = clone(draft);
  const matches = recipe.localAdjustments.filter(l => l.id === id);
  const layer = matches[0];
  if (matches.length !== 1 || layer?.kind !== "LOCAL_RETOUCH") throw new Error("柔肤层已变化，请重新选择。");
  if (bypass) layer.enabled = false;
  return recipe;
}

// Disabling an effective protected layer also removes its contribution to the
// Worker's shared eye/brow/lip guard for overlapping retouch layers.
export function sharesProtection(draft: Recipe, layer: LocalRetouch) {
  const mask = layer.mask;
  return layer.enabled && layer.params.amount > 0 && mask.kind === "PROTECTED_RADIAL" &&
    !mask.inverted && mask.protection > 0 && draft.localAdjustments.some(l =>
      l.id !== layer.id && l.kind === "LOCAL_RETOUCH" && l.enabled && l.params.amount > 0 && l.params.sharedProtection?.enabled);
}
