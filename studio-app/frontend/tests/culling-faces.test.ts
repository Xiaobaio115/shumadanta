import { describe, expect, it } from "vitest";
import { reviewFaces } from "../src/domain/culling-faces";
import { faceReviewDetection, faceReviewItem } from "./culling-faces.fixture";
const source = faceReviewItem().analysis!;
describe("R24 geometric eye review boundaries", () => {
  it.each([
    [0.1, "SMALL"],
    [0.16, "SMALL"],
    [0.19, "BORDERLINE"],
    [0.22, "OPENING"],
    [0.3, "OPENING"],
  ])("measures known eye geometry %s", (ratio, state) => {
    const result = reviewFaces(faceReviewDetection(Number(ratio)), source)[0]!;
    expect(result.eyes.map((eye) => eye.state)).toEqual([state, state]);
    expect(result.eyes[0]!.ratio).toBeCloseTo(Number(ratio), 8);
    expect(result.mouthRatio).toBeCloseTo(0.125, 8);
  });
  it("uses pixels, preserving measurements when the source aspect ratio changes", () => {
    const value = faceReviewDetection();
    value.height = 1600;
    value.detectorWidth = 800;
    value.detectorHeight = 1280;
    value.faces[0]!.mesh = value.faces[0]!.mesh!.map(([x, y]) => [x, y / 2]);
    const output = reviewFaces(value, { ...source, height: 1600 })[0]!;
    expect(output.eyes[0]!.ratio).toBeCloseTo(0.3);
    expect(output.mouthRatio).toBeCloseTo(0.125);
  });
  it("remains stable under moderate roll and orders sides by the photograph", () => {
    const value = faceReviewDetection();
    value.faces[0]!.mesh = value.faces[0]!.mesh!.map(([x, y]) => {
      const u = x * 1000 - 500,
        v = y * 800 - 400;
      return [
        (500 + u * Math.cos(0.3) - v * Math.sin(0.3)) / 1000,
        (400 + u * Math.sin(0.3) + v * Math.cos(0.3)) / 800,
      ];
    });
    const output = reviewFaces(value, source)[0]!;
    expect(output.eyes.map((eye) => eye.side)).toEqual(["左", "右"]);
    expect(output.eyes[0]!.ratio).toBeCloseTo(0.3);
    expect(output.eyes[1]!.ratio).toBeCloseTo(0.3);
  });
  it.each(["tiny", "clipped", "asymmetric", "profile", "degenerate"])(
    "withholds classifications for %s geometry",
    (mode) => {
      const value = faceReviewDetection();
      const face = value.faces[0]!;
      if (mode === "tiny") {
        value.width = 100;
        value.height = 80;
        value.detectorWidth = 100;
        value.detectorHeight = 80;
      }
      if (mode === "clipped") face.x = 0;
      if (mode === "asymmetric") face.mesh![133] = [0.39, 0.4375];
      if (mode === "profile") face.mesh![1] = [0.7, 0.5];
      if (mode === "degenerate") face.mesh![133] = [...face.mesh![33]!];
      const result = reviewFaces(value, {
        ...source,
        width: value.width,
        height: value.height,
      })[0]!;
      expect(
        result.eyes.every(
          (eye) => eye.state === "UNKNOWN" && eye.ratio === null,
        ),
      ).toBe(true);
      expect(result.mouthRatio).toBeNull();
    },
  );
  it("handles a valid no-face result without judging photograph quality", () => {
    const value = faceReviewDetection();
    value.faces = [];
    expect(reviewFaces(value, source)).toEqual([]);
  });
  it("keeps independent face measurements and bounds crop rectangles", () => {
    const value = faceReviewDetection();
    value.faces.push({
      ...structuredClone(value.faces[0]!),
      id: "face-2",
      confidence: 0.95,
    });
    for (const id of [160, 144, 158, 153, 385, 380, 387, 373])
      value.faces[1]!.mesh![id]![1] = 350 / 800;
    const result = reviewFaces(value, source);
    expect(result[0]!.eyes[0]!.state).toBe("OPENING");
    expect(result[1]!.eyes[0]!.state).toBe("SMALL");
    for (const face of result) {
      expect(face.crop[0]).toBeGreaterThanOrEqual(0);
      expect(face.crop[0] + face.crop[2]).toBeLessThanOrEqual(source.width);
      expect(face.crop[1] + face.crop[3]).toBeLessThanOrEqual(source.height);
    }
  });
  it("rejects wrong source / model / malformed points", () => {
    const value = faceReviewDetection();
    expect(() =>
      reviewFaces(value, { ...source, sourceSha256: "1".repeat(64) }),
    ).toThrow();
    value.modelSha256 = "0".repeat(64);
    expect(() => reviewFaces(value, source)).toThrow();
    const invalid = faceReviewDetection();
    invalid.faces[0]!.mesh![33] = [NaN, 0.4];
    expect(() => reviewFaces(invalid, source)).toThrow();
  });
});
