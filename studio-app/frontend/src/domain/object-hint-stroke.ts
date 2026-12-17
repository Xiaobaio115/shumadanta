/** Bounded, source-space samples for an explicit correction stroke.
 * A stroke is transient input to existing point hints, not a saved brush mask.
 */
export interface HintPoint { x: number; y: number }
export class ObjectHintStroke {
  readonly points: HintPoint[] = [];
  problem: "outside" | "limit" | null = null;
  private last: HintPoint;
  private remaining: number;
  private readonly spacing: number;
  constructor(point: HintPoint, private width: number, private height: number,
    radius: number, private capacity: number) {
    this.last = point;
    this.spacing = Math.max(.01, radius * Math.min(width, height));
    this.remaining = this.spacing;
    if (![width, height, radius, capacity].every(Number.isFinite) || width < 2 || height < 2 ||
        radius < .001 || radius > .05 || !Number.isInteger(capacity) || capacity < 0 || capacity > 32) {
      this.problem = "limit"; return;
    }
    this.append(point);
  }
  private valid(point: HintPoint) {
    return [point.x, point.y].every(v => Number.isFinite(v) && v >= 0 && v <= 1);
  }
  private distance(a: HintPoint, b: HintPoint) {
    return Math.hypot((b.x-a.x)*(this.width-1), (b.y-a.y)*(this.height-1));
  }
  private append(point: HintPoint) {
    if (!this.valid(point)) { this.problem = "outside"; return; }
    // Keep at most one over-budget marker, so the entire stroke can be rejected.
    this.points.push({ ...point });
    if (this.points.length > this.capacity) this.problem = "limit";
  }
  extend(point: HintPoint) {
    if (this.problem) return;
    if (!this.valid(point)) { this.problem = "outside"; return; }
    const from = this.last, length = this.distance(from, point);
    if (length <= 1e-9) return;
    let traveled = this.remaining;
    while (traveled <= length + 1e-9) {
      const t = Math.min(1, traveled / length);
      this.append({ x: from.x + (point.x-from.x)*t, y: from.y + (point.y-from.y)*t });
      if (this.problem) return;
      traveled += this.spacing;
    }
    this.remaining = traveled - length;
    this.last = { ...point };
  }
  finish(point: HintPoint) {
    this.extend(point);
    if (!this.problem && this.distance(this.points[this.points.length-1], point) > 1e-7) this.append(point);
    return this.points;
  }
}
