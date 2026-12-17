import type { GeometryTarget, ManualControlPoint, Recipe } from "../api/types";
import { FEATURE_INFO } from "./parametric-geometry";

const mixedTransitionError =
  "自动五官形变与手动液化或身体形变混用时，不能新增、修改或重排仍有效的形变。请先将冲突形变归零、停用或删除；仅降低到非零强度仍会拒绝。";

const activeTarget = (target: GeometryTarget): boolean =>
  target.enabled && target.amount !== 0;

const activeManual = (point: ManualControlPoint): boolean =>
  point.enabled && point.strength !== 0 && (point.dx !== 0 || point.dy !== 0);

function sameTarget(previous: GeometryTarget, next: GeometryTarget): boolean {
  return (
    previous.kind === next.kind &&
    previous.version === next.version &&
    previous.feature === next.feature &&
    previous.groupId === next.groupId &&
    previous.amount === next.amount &&
    previous.anchors.length === next.anchors.length &&
    previous.anchors.every(
      ([x, y], index) => {
        const anchor = next.anchors[index];
        return anchor !== undefined && x === anchor[0] && y === anchor[1];
      },
    )
  );
}

function sameManual(previous: ManualControlPoint, next: ManualControlPoint): boolean {
  return (
    previous.kind === next.kind &&
    previous.version === next.version &&
    previous.x === next.x &&
    previous.y === next.y &&
    previous.dx === next.dx &&
    previous.dy === next.dy &&
    previous.radius === next.radius &&
    previous.strength === next.strength
  );
}

// Schema validation supplies unique IDs within each array. Every surviving
// active operation must retain its ID, effective fields and relative order.
function unchangedSubsequence<T extends { id: string }>(
  previous: T[],
  next: T[],
  same: (previous: T, next: T) => boolean,
): boolean {
  let cursor = 0;
  for (const operation of next) {
    while (cursor < previous.length && previous[cursor]?.id !== operation.id) cursor++;
    const candidate = previous[cursor];
    if (!candidate || !same(candidate, operation)) return false;
    cursor++;
  }
  return true;
}

/**
 * Edit policy for schema-valid geometry, not a recipe/load/render validator.
 * Historical mixed geometry may keep its effective state or remove operations.
 * Call before committing an edit, with the unchanged previous geometry.
 */
export function geometryTransitionError(
  previous: Recipe["geometry"],
  next: Recipe["geometry"],
): string {
  const targets = next.targets.filter(activeTarget);
  const manual = next.manualControlPoints.filter(activeManual);
  const hasFace = targets.some((target) => FEATURE_INFO[target.feature].mesh.length > 0);
  const hasBody = targets.some((target) => FEATURE_INFO[target.feature].mesh.length === 0);
  if (!hasFace || (!hasBody && manual.length === 0)) return "";
  return unchangedOperations(previous, targets, manual) ? "" : mixedTransitionError;
}

// Compare with the actual parent, not just the last slider step. A reduction
// of an unsaved edit may still leave other new operations to verify.
export function requiresFaceLandmarks(previous: Recipe["geometry"], next: Recipe["geometry"]): boolean {
  const targets = next.targets.filter(activeTarget);
  return targets.some(t => FEATURE_INFO[t.feature].mesh.length > 0) &&
    !unchangedOperations(previous, targets, next.manualControlPoints.filter(activeManual));
}

function unchangedOperations(
  previous: Recipe["geometry"], targets: GeometryTarget[], manual: ManualControlPoint[],
): boolean {

  // The renderer applies targets in array order, followed by manual points in
  // array order. Ignore inactive entries, but preserve both active subsequences.
  const targetsUnchanged = unchangedSubsequence(
    previous.targets.filter(activeTarget), targets, sameTarget,
  );
  const manualUnchanged = unchangedSubsequence(
    previous.manualControlPoints.filter(activeManual), manual, sameManual,
  );
  return targetsUnchanged && manualUnchanged;
}
