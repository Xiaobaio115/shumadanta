import type { ManualMask } from "../api/types";
export function validMask(mask: ManualMask) {
  if (
    ![mask.x1, mask.y1, mask.x2, mask.y2, mask.feather].every(
      (n) => Number.isFinite(n) && n >= 0 && n <= 1,
    )
  )
    return false;
  const dx = mask.x2 - mask.x1,
    dy = mask.y2 - mask.y1;
  return (mask.kind === "RADIAL" || mask.kind === "PROTECTED_RADIAL")
    ? dx >= 0.01 - 1e-12 && dy >= 0.01 - 1e-12
    : mask.kind === "LINEAR" && Math.hypot(dx, dy) >= 0.01 - 1e-12;
}
export function drawnMask(
  mask: ManualMask,
  start: { x: number; y: number },
  end: { x: number; y: number },
): ManualMask | null {
  const next = { ...mask, x1: start.x, y1: start.y, x2: end.x, y2: end.y };
  if (mask.kind !== "LINEAR")
    Object.assign(next, {
      x1: Math.min(start.x, end.x),
      y1: Math.min(start.y, end.y),
      x2: Math.max(start.x, end.x),
      y2: Math.max(start.y, end.y),
    });
  return validMask(next) ? next : null;
}

export interface MaskPoint {
  x: number;
  y: number;
}

export type MaskHandle =
  | "feature-eye-1"
  | "feature-eye-2"
  | "feature-mouth"
  | "move"
  | "draw"
  | "nw"
  | "n"
  | "ne"
  | "e"
  | "se"
  | "s"
  | "sw"
  | "w"
  | "start"
  | "end";

const minimumMaskSize = 0.01;
const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, value));

// Use the pointer-down mask and point for every preview, including after a
// boundary is reached, so handle offsets and cancelled drags cannot accumulate.
export function transformedMask(
  mask: ManualMask,
  start: MaskPoint,
  end: MaskPoint,
  handle: MaskHandle,
): ManualMask | null {
  if (
    !mask ||
    !start ||
    !end ||
    typeof mask.inverted !== "boolean" ||
    !validMask(mask) ||
    ![start.x, start.y, end.x, end.y].every(Number.isFinite)
  )
    return null;

  if (handle === "draw") return drawnMask(mask, start, end);

  let dx = end.x - start.x;
  let dy = end.y - start.y;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;

  const next = { ...mask };
  if (handle.startsWith("feature-")) {
    if (next.kind !== "PROTECTED_RADIAL") return null;
    const id = handle.slice(8);
    if (!next.features.some(f => f.id === id)) return null;
    next.features = next.features.map(f => f.id === id ? { ...f,
      x: clamp(f.x + dx / (mask.x2 - mask.x1), 0, 1),
      y: clamp(f.y + dy / (mask.y2 - mask.y1), 0, 1) } : { ...f });
    return next;
  }
  switch (handle) {
    case "move":
      dx = clamp(
        dx,
        -Math.min(mask.x1, mask.x2),
        1 - Math.max(mask.x1, mask.x2),
      );
      dy = clamp(
        dy,
        -Math.min(mask.y1, mask.y2),
        1 - Math.max(mask.y1, mask.y2),
      );
      next.x1 += dx;
      next.x2 += dx;
      next.y1 += dy;
      next.y2 += dy;
      break;
    case "start":
    case "end":
      if (mask.kind !== "LINEAR") return null;
      if (handle === "start") {
        next.x1 = clamp(mask.x1 + dx, 0, 1);
        next.y1 = clamp(mask.y1 + dy, 0, 1);
      } else {
        next.x2 = clamp(mask.x2 + dx, 0, 1);
        next.y2 = clamp(mask.y2 + dy, 0, 1);
      }
      break;
    case "nw":
    case "n":
    case "ne":
    case "e":
    case "se":
    case "s":
    case "sw":
    case "w":
      if (mask.kind === "LINEAR") return null;
      if (dx !== 0 && handle.includes("w"))
        next.x1 = clamp(
          mask.x1 + dx,
          0,
          Math.max(0, mask.x2 - minimumMaskSize),
        );
      if (dx !== 0 && handle.includes("e"))
        next.x2 = clamp(
          mask.x2 + dx,
          Math.min(1, mask.x1 + minimumMaskSize),
          1,
        );
      if (dy !== 0 && handle.includes("n"))
        next.y1 = clamp(
          mask.y1 + dy,
          0,
          Math.max(0, mask.y2 - minimumMaskSize),
        );
      if (dy !== 0 && handle.includes("s"))
        next.y2 = clamp(
          mask.y2 + dy,
          Math.min(1, mask.y1 + minimumMaskSize),
          1,
        );
      break;
    default:
      return null;
  }
  return validMask(next) ? next : null;
}
