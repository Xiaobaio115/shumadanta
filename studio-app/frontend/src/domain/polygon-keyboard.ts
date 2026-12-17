import type { PolygonMask } from "../api/types";
import { plainNavigation } from "./keyboard-navigation";
import { maskError } from "./mask-validation";
import { movePolygonMask, polygonV2Error, withPolygonContours, type PolygonRing } from "./polygon-geometry";

export type PolygonKeyboardTarget = { kind: "move" } | { kind: "vertex"; index: number; hole?: number };
export type PolygonKeyboardStep = { x: number; y: number };
export type PolygonKeyboardResult =
  | { kind: "updated"; mask: PolygonMask; clamped: boolean }
  | { kind: "unchanged" | "rejected"; message: string };

/** CSS pixels in the displayed image frame, independent of source pixels and DPR. */
export function polygonKeyboardStep(event: Pick<KeyboardEvent,
  "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "isComposing" | "defaultPrevented"
>): PolygonKeyboardStep | null {
  if (!plainNavigation(event)) return null;
  const direction = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[event.key];
  if (!direction) return null;
  const pixels = event.shiftKey ? 10 : 1;
  return { x: direction[0] * pixels, y: direction[1] * pixels };
}

/** Ignore rounding noise as well as exact no-ops before emitting an edit. */
export function samePolygonContours(a: PolygonMask, b: PolygonMask): boolean {
  const rings = (mask: PolygonMask): PolygonRing[] => [mask.points, ...(mask.version === 2 ? mask.holes : [])];
  const left = rings(a), right = rings(b);
  return a.version === b.version && left.length === right.length && left.every((ring, r) =>
    ring.length === right[r]!.length && ring.every((point, i) => point.every((n, axis) => Math.abs(n - right[r]![i]![axis]!) <= 1e-12)));
}

export function nudgePolygonKeyboard(
  mask: PolygonMask, target: PolygonKeyboardTarget, step: PolygonKeyboardStep,
  frame: { width: number; height: number },
): PolygonKeyboardResult {
  if (![frame.width, frame.height].every(n => Number.isFinite(n) && n > 0) || ![step.x, step.y].every(Number.isFinite))
    return { kind: "rejected", message: "画布尺寸暂不可用，本次调整未提交。" };
  const dx = step.x / frame.width, dy = step.y / frame.height;
  let next: PolygonMask;
  if (target.kind === "move") {
    // A single clamped translation preserves every hole and the ring topology.
    next = movePolygonMask(mask, dx, dy);
  } else {
    const hole = target.hole ?? -1;
    const ring = hole === -1 ? mask.points : mask.version === 2 ? mask.holes[hole] : undefined;
    if (!Number.isInteger(hole) || hole < -1 || !Number.isInteger(target.index) || !ring?.[target.index])
      return { kind: "rejected", message: "当前顶点不可用，本次调整未提交。" };
    next = withPolygonContours(mask, mask.points);
    const edited = hole === -1 ? next.points : next.version === 2 ? next.holes[hole]! : [];
    const point = edited[target.index]!;
    edited[target.index] = [point[0] + dx, point[1] + dy];
  }
  if (samePolygonContours(mask, next)) return { kind: "unchanged", message: "选区未移动，已到画布边界。" };
  // Newly edited v1 vertices must also be simple rings, without changing the
  // persisted version or tightening the legacy mask validator for other callers.
  const problem = maskError(next) || (target.kind === "vertex" && next.version === 1 ? polygonV2Error(next.points, []) : "");
  if (problem) return { kind: "rejected", message: problem + " 本次调整未提交。" };
  const clamped = target.kind === "move" && (
    Math.abs(next.points[0]![0] - mask.points[0]![0] - dx) > 1e-12 ||
    Math.abs(next.points[0]![1] - mask.points[0]![1] - dy) > 1e-12);
  return { kind: "updated", mask: next, clamped };
}
