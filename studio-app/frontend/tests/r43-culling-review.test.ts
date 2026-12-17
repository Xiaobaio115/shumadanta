import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { reviewFaces } from "../src/domain/culling-faces";
import { bilateralNarrowingSupported, blinkHint, blinkLabels, reviewBlinkPair } from "../src/domain/culling-expression";
import { faceReviewDetection } from "./culling-faces.fixture";
import type { FaceDetection, FaceExpression } from "../src/api/types";

function expression(left = .28, right = .24): FaceExpression {
  return { version: "mediapipe-expression-v1", scores: {
    eyeBlinkLeft: left, eyeBlinkRight: right, eyeWideLeft: .01, eyeWideRight: .01,
    mouthSmileLeft: 0, mouthSmileRight: 0, jawOpen: 0,
  } };
}
const signal = (blink = .25, ratio: number | null = .19, wide = .01) => ({ blink, ratio, wide });
const review = (value: FaceDetection) => reviewFaces(value, value)[0]!;

describe("R43 bounded eye review", () => {
  it("keeps weak bilateral narrowing distinct from closure and isolated weak signals", () => {
    expect(reviewBlinkPair([signal(), signal(.28)])).toEqual(["NARROW_SIGNAL", "NARROW_SIGNAL"]);
    expect(reviewBlinkPair([signal(), signal(.1, .3)])).toEqual(["UNCERTAIN", "OPEN_SIGNAL"]);
    expect(bilateralNarrowingSupported([signal()])).toBe(false);
    expect(bilateralNarrowingSupported([])).toBe(false);
  });
  it.each([
    [signal(.199), signal()], [signal(.25, .201), signal()],
    [signal(.25, .19, .051), signal()], [signal(.25, null), signal()],
    [signal(NaN), signal()], [signal(Infinity), signal()],
    [signal(.25, -1), signal()], [signal(.25, .19, NaN), signal()],
  ])("requires both finite signals inside every closure band", (a, b) => {
    expect(bilateralNarrowingSupported([a, b])).toBe(false);
    expect(reviewBlinkPair([a, b])).not.toEqual(["NARROW_SIGNAL", "NARROW_SIGNAL"]);
  });
  it("keeps strong unilateral closure, but rejects contradictory widening", () => {
    expect(reviewBlinkPair([signal(.8, .1), signal(.1, .3)])).toEqual(["CLOSED", "OPEN_SIGNAL"]);
    expect(reviewBlinkPair([signal(.8, .1, .5), signal(.1, .3)])).toEqual(["UNCERTAIN", "OPEN_SIGNAL"]);
  });
  it.each([NaN, Infinity, -1, 1.1])("does not treat invalid scores as closure: %s", value => {
    expect(blinkHint(value, .1)).toBe("UNCERTAIN");
    expect(blinkHint(.8, value)).toBe("UNCERTAIN");
  });
  it("keeps low-blink evidence distinct from both confirmed OPEN and UNKNOWN", () => {
    const hints = reviewBlinkPair([signal(.1, .3), signal(.05, .28)]);
    expect(hints).toEqual(["OPEN_SIGNAL", "OPEN_SIGNAL"]);
    for (const hint of hints) {
      expect(hint).not.toBe("OPEN"); // Existing component marks every non-OPEN cue needs-review.
      expect(blinkLabels[hint]).toContain("需看原图");
    }
  });
  it("keeps historical missing expression unavailable", () => {
    const value = faceReviewDetection(.19);
    expect(review(value).expression.available).toBe(false);
    expect(review(value).expression.eyes.map(e => e.hint)).toEqual(["UNAVAILABLE", "UNAVAILABLE"]);
  });
  it.each([.05, .95])("relaxes only the nose margin %s for bilateral narrowing, not mouth or open eyes", position => {
    const value = faceReviewDetection(.19);
    value.faces[0]!.mesh![1] = [(400 + 200 * position) / 1000, .5125];
    value.faces[0]!.expression = expression();
    const before = structuredClone(value);
    const result = review(value);
    expect(result.expression.eyes.map(e => e.hint)).toEqual(["NARROW_SIGNAL", "NARROW_SIGNAL"]);
    expect(result.eyes.every(e => e.ratio !== null)).toBe(true);
    expect(result.mouthRatio).toBeNull();
    expect(result.expression.mouth).toContain("不可靠");
    expect(result.caution).toContain("偏侧");
    expect(value).toEqual(before);
    value.faces[0]!.expression = expression(.1, .1);
    expect(review(value).eyes.every(e => e.state === "UNKNOWN")).toBe(true);
  });
  it.each(["clipped", "tiny", "profile", "asymmetric", "degenerate"])("does not rescue %s geometry", kind => {
    const value = faceReviewDetection(.19);
    const face = value.faces[0]!;
    face.expression = expression();
    if (kind === "clipped") face.x = 0;
    if (kind === "tiny") { value.width = 100; value.height = 80; value.detectorWidth = 100; value.detectorHeight = 80; }
    if (kind === "profile") face.mesh![1] = [.7, .5];
    if (kind === "asymmetric") face.mesh![133] = [.39, .4375];
    if (kind === "degenerate") face.mesh![133] = [...face.mesh![33]!];
    const result = review(value);
    expect(result.eyes.every(e => e.ratio === null)).toBe(true);
    expect(result.expression.eyes.map(e => e.hint)).toEqual(["UNCERTAIN", "UNCERTAIN"]);
  });
  it("isolates weak closure per face and preserves screen/model sides", () => {
    const value = faceReviewDetection(.19);
    const first = value.faces[0]!;
    first.expression = expression();
    const second = structuredClone(first);
    second.id = "face-2";
    second.expression = expression(.1, .9);
    value.faces.push(second);
    const result = reviewFaces(value, value);
    expect(result[0]!.expression.eyes.map(e => e.hint)).toEqual(["NARROW_SIGNAL", "NARROW_SIGNAL"]);
    expect(result[1]!.expression.eyes.map(e => e.hint)).toEqual(["CLOSED", "UNCERTAIN"]);
    expect(result[1]!.expression.eyes.map(e => e.blink)).toEqual([.9, .1]);
  });
});

// Hashed REAL R31 CPU inference, not invented geometry and not a new inference run.
const input = readFileSync(fileURLToPath(new URL("../../verification/r31-quality/landmarks.json", import.meta.url)));
expect(createHash("sha256").update(input).digest("hex")).toBe("117efa7f246c1296b7a27e7eb5fda547a41492ac8fd6ac567ae13dfb9f9e9f68");
const samples = JSON.parse(input.toString()).samples as {file: string; metrics: {faceDetection: FaceDetection}}[];
const real = (file: string) => { const value = samples.find(s => s.file === file)!.metrics.faceDetection; return reviewFaces(value, value); };
describe("R43 frozen real-photo regressions", () => {
  it.each(["closed-eyes-hat.jpg", "closed-eyes-color.jpg"])("retains review cues without classifying weak signals as closed in %s", file => {
    expect(real(file)[0]!.expression.eyes.map(e => e.hint)).toEqual(file === "closed-eyes-hat.jpg" ? ["NARROW_SIGNAL", "NARROW_SIGNAL"] : ["NARROW_SIGNAL", "CLOSED"]);
  });
  it("does not assert OPEN behind reflective glasses or call visible open eyes closed", () => {
    const faces = real("group-four.jpg");
    const reflected = faces.find(f => f.id === "face-3")!;
    expect(reflected.expression.eyes.map(e => e.hint)).toEqual(["OPEN_SIGNAL", "OPEN_SIGNAL"]);
    for (const id of ["face-1", "face-2", "face-6"]) {
      expect(faces.find(f => f.id === id)!.expression.eyes.every(e => e.hint !== "CLOSED")).toBe(true);
    }
    // This tilted profile only passed the old image-horizontal nose gate.
    // Face-axis projection correctly withholds both eyes and mouth measurements.
    expect(faces.find(f => f.id === "face-2")!.expression.eyes.map(e => e.hint)).toEqual(["UNCERTAIN", "UNCERTAIN"]);
    expect(faces.find(f => f.id === "face-2")!.mouthRatio).toBeNull();
  });
  it("retains ambiguous makeup, severe profile and undetected closed-eye limitations", () => {
    expect(real("closed-eyes-event.jpg")[0]!.expression.eyes.map(e => e.hint)).toEqual(["UNCERTAIN", "UNCERTAIN"]);
    expect(real("singer.jpg")[0]!.expression.eyes.map(e => e.hint)).toEqual(["UNCERTAIN", "UNCERTAIN"]);
    expect(real("closed-eyes-mono.jpg")).toEqual([]);
    expect(real("profile-man.jpg")).toEqual([]);
    expect(real("profile-woman.jpg")).toEqual([]);
  });
});
