import type { FaceExpression } from "../api/types";
export type BlinkHint = "CLOSED" | "NARROW_SIGNAL" | "OPEN" | "OPEN_SIGNAL" | "UNCERTAIN" | "UNAVAILABLE";
const lowBlinkLabel = "睁闭待核实。未见明显闭眼信号，需看原图";
export const blinkLabels: Record<BlinkHint, string> = {
  CLOSED: "疑似闭眼，请复核",
  NARROW_SIGNAL: "双眼开合偏小，请放大复核",
  OPEN: lowBlinkLabel,
  OPEN_SIGNAL: lowBlinkLabel,
  UNCERTAIN: "信号不确定，请复核",
  UNAVAILABLE: "未提供模型信号",
};
// Review bands, not probabilities or population-calibrated classifications.
export function blinkHint(blink: number | null, ratio: number | null): BlinkHint {
  if (blink === null) return "UNAVAILABLE";
  if (!unitValue(blink) || !unitValue(ratio)) return "UNCERTAIN";
  if (blink >= 0.55 && ratio <= 0.22) return "CLOSED";
  if (blink <= 0.2 && ratio >= 0.22) return "OPEN";
  return "UNCERTAIN";
}

export interface EyeBlinkSignal {
  blink: number | null;
  ratio: number | null;
  wide: number | null;
}
const unitValue = (value: number | null): value is number =>
  value !== null && Number.isFinite(value) && value >= 0 && value <= 1;

// Two mildly raised blink coefficients plus small apertures warrant a closer
// look, but smiling open eyes can produce the same pattern. Keep this weak cue
// distinct from CLOSED; never promote it into an eye-state classification.
// Both eyes must support it. No population calibration or occlusion detection.
export function bilateralNarrowingSupported(eyes: readonly EyeBlinkSignal[]): boolean {
  return eyes.length === 2 && eyes.every(({ blink, ratio, wide }) =>
    unitValue(blink) && blink >= 0.2 &&
    unitValue(ratio) && ratio <= 0.2 &&
    unitValue(wide) && wide <= 0.05,
  );
}

export function reviewBlinkPair(eyes: readonly EyeBlinkSignal[]): BlinkHint[] {
  const bilateral = bilateralNarrowingSupported(eyes);
  return eyes.map(({ blink, ratio, wide }) => {
    const hint = blinkHint(blink, ratio);
    if (hint === "CLOSED" && wide !== null && (!unitValue(wide) || wide > 0.05))
      return "UNCERTAIN";
    if (hint === "CLOSED") return hint;
    if (bilateral) return "NARROW_SIGNAL";
    // The stored model has no per-eye visibility / occlusion signal. Low blink
    // plus an opening cannot confirm OPEN behind reflective glasses. Keep this
    // distinct from UNKNOWN, and keep the existing UI's needs-review treatment.
    return hint === "OPEN" ? "OPEN_SIGNAL" : hint;
  });
}

export function mouthHint(expression: FaceExpression | undefined, reliable: boolean): string {
  if (!expression) return "未提供嘴部表情信号";
  if (!reliable) return "嘴部信号不可靠，请放大复核";
  const scores = expression.scores;
  const hints = [];
  if (Math.min(scores.mouthSmileLeft, scores.mouthSmileRight) >= 0.45) hints.push("嘴角上扬较明显");
  if (scores.jawOpen >= 0.35) hints.push("嘴部张开较明显");
  return hints.length ? hints.join("；") : "嘴部信号较弱，请结合原图";
}
