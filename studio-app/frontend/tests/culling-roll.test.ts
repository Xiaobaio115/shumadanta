import { describe, expect, it } from "vitest";
import { reviewFaces } from "../src/domain/culling-faces";
import { faceReviewDetection } from "./culling-faces.fixture";
import { rotateReviewGeometry } from "./culling-roll.fixture";

const angles = [-120, -90, -75, -60, -45, 45, 60, 75, 90, 120, 180];
function detection(ratio: number, left: number, right = left) {
  const value = faceReviewDetection(ratio);
  value.faces[0]!.expression = { version: "mediapipe-expression-v1", scores: {
    eyeBlinkLeft: left, eyeBlinkRight: right, eyeWideLeft: 0, eyeWideRight: 0,
    mouthSmileLeft: .8, mouthSmileRight: .7, jawOpen: .5,
  } };
  return value;
}

describe("eye review uses the face axis rather than the image horizontal", () => {
  it.each(angles)("keeps closed, open and weak evidence unchanged at %s degrees", angle => {
    for (const [ratio, blink, hint] of [[.1, .8, "CLOSED"], [.3, .1, "OPEN_SIGNAL"], [.19, .25, "NARROW_SIGNAL"]] as const) {
      const source = detection(ratio, blink);
      const value = rotateReviewGeometry(source, angle), before = structuredClone(value);
      const result = reviewFaces(value, value)[0]!;
      expect(result.expression.eyes.map(e => e.hint)).toEqual([hint, hint]);
      for (const eye of result.eyes) expect(eye.ratio).toBeCloseTo(ratio, 10);
      expect(result.mouthRatio).toBeCloseTo(.125, 10);
      expect(result.expression.mouth).toContain("嘴角上扬");
      expect(value).toEqual(before);
    }
  });
  it.each(angles)("does not rescue severe profiles by rolling them %s degrees", angle => {
    for (const position of [-.15, 1.15]) {
      const value = detection(.1, .8);
      value.faces[0]!.mesh![1] = [(400 + 200 * position) / 1000, .5125];
      const rotated = rotateReviewGeometry(value, angle), result = reviewFaces(rotated, rotated)[0]!;
      expect(result.expression.eyes.map(e => e.hint)).toEqual(["UNCERTAIN", "UNCERTAIN"]);
      expect(result.eyes.every(e => e.ratio === null)).toBe(true);
      expect(result.mouthRatio).toBeNull();
    }
  });
  it.each(angles)("preserves the narrow-cue margin without relaxing mouth or open-eye evidence at %s degrees", angle => {
    for (const position of [.05, .95]) {
      const value = detection(.19, .25);
      value.faces[0]!.mesh![1] = [(400 + 200 * position) / 1000, .5125];
      const rotated = rotateReviewGeometry(value, angle);
      const result = reviewFaces(rotated, rotated)[0]!;
      expect(result.expression.eyes.map(e => e.hint)).toEqual(["NARROW_SIGNAL", "NARROW_SIGNAL"]);
      expect(result.mouthRatio).toBeNull();
      expect(result.expression.mouth).toContain("不可靠");
      rotated.faces[0]!.expression!.scores.eyeBlinkLeft = .1;
      rotated.faces[0]!.expression!.scores.eyeBlinkRight = .1;
      expect(reviewFaces(rotated, rotated)[0]!.eyes.every(e => e.state === "UNKNOWN")).toBe(true);
    }
  });
  it("keeps model identity when screen left/right reverse", () => {
    const value = detection(.1, .9, .1), rotated = rotateReviewGeometry(value, 180);
    const result = reviewFaces(rotated, rotated)[0]!;
    expect(result.expression.eyes.map(e => [e.side, e.blink, e.hint])).toEqual([
      ["左", .9, "CLOSED"], ["右", .1, "UNCERTAIN"],
    ]);
  });
  it("withholds signals for small eyes even when their screen gap is wide enough", () => {
    const value = detection(.1, .8); value.width = 100; value.height = 80;
    value.detectorWidth = 100; value.detectorHeight = 80;
    const rotated = rotateReviewGeometry(value, 60);
    expect(reviewFaces(rotated, rotated)[0]!.eyes.every(e => e.state === "UNKNOWN")).toBe(true);
  });
});
