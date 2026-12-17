import type { Overlay, Photo, Recipe } from "../api/types";
import { overlayBox } from "./overlay-transform";
import { sourceDimensions } from "./reshape";
import { framedSize } from "./super-resolution";

type Box = { left: number; right: number; top: number; bottom: number };
type Source = Pick<Photo, "width" | "height" | "orientation">;

// Retouch masks use upright source coordinates. Overlays use the final crop.
// Use the same integer crop edges as the renderer. No new detection or draft write.
function visibleFaces(photo: Source, draft: Recipe, frame: { width: number; height: number }) {
  const source = sourceDimensions(photo, frame);
  const { crop, rotateQuarterTurns: turns, flipX, flipY } = draft.framing;
  const left = Math.floor(crop.x * source.width), top = Math.floor(crop.y * source.height);
  function project(u: number, v: number) {
    let x = (u * source.width - left) / (turns % 2 ? frame.height : frame.width);
    let y = (v * source.height - top) / (turns % 2 ? frame.width : frame.height);
    for (let i = 0; i < turns; i++) [x, y] = [1 - y, x];
    return { x: flipX ? 1 - x : x, y: flipY ? 1 - y : y };
  }
  const faces: Box[] = [];
  for (const layer of draft.localAdjustments) {
    const m = layer.mask;
    if (layer.kind !== "LOCAL_RETOUCH" || !layer.enabled || m.kind !== "PROTECTED_RADIAL" || m.inverted) continue;
    const a = project(m.x1, m.y1), b = project(m.x2, m.y2);
    const box = { left: Math.max(0, Math.min(a.x,b.x)), right: Math.min(1, Math.max(a.x,b.x)),
      top: Math.max(0, Math.min(a.y,b.y)), bottom: Math.min(1, Math.max(a.y,b.y)) };
    if (box.left < box.right && box.top < box.bottom) faces.push(box);
  }
  return faces;
}

export function initialCaptionPosition(photo: Source, draft: Recipe, layer: Overlay) {
  const frame = framedSize(photo, draft);
  if (!frame || layer.kind !== "TEXT") return null;
  const faces = visibleFaces(photo, draft, frame);
  if (!faces.length) return null;
  const { width, height } = overlayBox(layer, frame);
  const rx = width / (2 * frame.width), ry = height / (2 * frame.height);
  const occupied = draft.overlays.filter(l => l.enabled && l.opacity > 0).map(l => {
    const size = overlayBox(l, frame), angle = l.rotation * Math.PI / 180;
    const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
    const dx = (size.width*c + size.height*s) / (2 * frame.width);
    const dy = (size.width*s + size.height*c) / (2 * frame.height);
    return { left:l.x-dx, right:l.x+dx, top:l.y-dy, bottom:l.y+dy };
  });
  // Prefer a clear centre, then the lower corners. Faces take precedence over
  // other overlays. If the frame is crowded, minimise overlap with the face boxes.
  const xs = [rx + .06, .94 - rx, .5], ys = [.92 - ry, .08 + ry, .5];
  let best = { x: layer.x, y: layer.y }, bestFace = Infinity, bestOther = Infinity;
  for (const {x,y} of [best, ...ys.flatMap(y => xs.map(x => ({x,y})))]) {
    const overlap = (boxes: Box[]) => boxes.reduce((sum,b) => sum +
      Math.max(0, Math.min(x+rx,b.right+.025)-Math.max(x-rx,b.left-.025)) *
      Math.max(0, Math.min(y+ry,b.bottom+.025)-Math.max(y-ry,b.top-.025)), 0);
    const face = overlap(faces), other = overlap(occupied);
    if (face === 0 && other === 0) return {x,y};
    if (face < bestFace || (face === bestFace && other < bestOther)) {
      best = {x,y}; bestFace = face; bestOther = other;
    }
  }
  return best;
}
