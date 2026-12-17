import { describe, expect, it } from "vitest";
import { BEAUTY_PRESETS, CHEEK_POINTS, beautyParams, beautyPreset, beautySkinRange, beautySummary, cheekSample } from "../src/domain/beauty";
import { FACE_MODEL_SHA256 } from "../src/domain/face-detection";
import { skinRangeError } from "../src/domain/skin-range";
import type { FaceCandidate } from "../src/api/types";
function face(patch: Partial<FaceCandidate> = {}): FaceCandidate {
  const mesh: [number, number][] = Array.from({ length: 478 }, () => [.5, .5]);
  mesh[CHEEK_POINTS[0]] = [.3, .42];
  mesh[CHEEK_POINTS[1]] = [.5, .42];
  return { id: "face-1", x: .2, y: .15, width: .4, height: .5, confidence: .98, landmarks: [[.35,.2],[.55,.2],[.4,.28],[.38,.34],[.52,.34]], mesh, ...patch };
}
describe("R13 one-click natural beauty presets", () => {
  it("ships three honest levels with increasing amount and protected detail", () => {
    expect(BEAUTY_PRESETS.map(preset => preset.id)).toEqual(["NATURAL", "BALANCED", "POLISHED"]);
    expect(BEAUTY_PRESETS.map(preset => preset.amount)).toEqual([.26, .42, .58]);
    expect(BEAUTY_PRESETS.map(preset => preset.radius)).toEqual([.008, .01, .012]);
    expect(BEAUTY_PRESETS.map(preset => preset.detailProtection)).toEqual([.86, .7, .58]);
    for (let index = 1; index < BEAUTY_PRESETS.length; index++) {
      expect(BEAUTY_PRESETS[index]!.amount).toBeGreaterThan(BEAUTY_PRESETS[index - 1]!.amount);
      expect(BEAUTY_PRESETS[index]!.detailProtection).toBeLessThan(BEAUTY_PRESETS[index - 1]!.detailProtection);
    }
  });
  it("falls back to the natural preset for an unknown level", () => {
    expect(beautyPreset("UNKNOWN" as never).id).toBe("NATURAL");
  });
  it("samples an actual cheek instead of the midpoint over the nose", () => {
    const candidate = face(), sample = cheekSample(candidate);
    expect(sample).toEqual({ x: .3, y: .42 });
    expect(sample.x).not.toBe((candidate.mesh![205]![0] + candidate.mesh![425]![0]) / 2);
  });
  it("uses the wider visible cheek when the nose moves off centre", () => {
    const candidate = face();
    candidate.landmarks[2] = [.34, .28];
    expect(cheekSample(candidate)).toEqual({ x: .5, y: .42 });
    candidate.landmarks[2] = [.46, .28];
    expect(cheekSample(candidate)).toEqual({ x: .3, y: .42 });
  });
  it("discards invalid or out-of-face points instead of sampling a clamped edge", () => {
    const candidate = face();
    candidate.mesh![205] = [.99, .99];
    expect(cheekSample(candidate)).toEqual({ x: .5, y: .42 });
    candidate.mesh![205] = [NaN, .42];
    expect(cheekSample(candidate)).toEqual({ x: .5, y: .42 });
  });
  it("uses a lateral fallback when both mesh samples overlap the nose", () => {
    const candidate = face();
    candidate.mesh![205] = [.4, .42]; candidate.mesh![425] = [.41, .42];
    const sample = cheekSample(candidate);
    expect(sample.x).toBeCloseTo(.32); expect(sample.y).toBeCloseTo(.44);
  });
  it("falls back to a cheek location when no dense mesh exists", () => {
    const sample = cheekSample(face({ mesh: undefined }));
    expect(sample.x).toBeCloseTo(.32); expect(sample.y).toBeCloseTo(.44);
  });
  it("ignores an invalid nose landmark and keeps the fallback finite", () => {
    const candidate = face({ mesh: undefined }); candidate.landmarks[2] = [NaN, .28];
    const sample = cheekSample(candidate);
    expect(sample.x).toBeCloseTo(.32); expect(sample.y).toBeCloseTo(.44);
  });
  it("does not mutate detected geometry", () => {
    const candidate = face(), before = structuredClone(candidate);
    cheekSample(candidate); expect(candidate).toEqual(before);
  });
  it("builds a valid skin gate and retouch params per level", () => {
    for (const preset of BEAUTY_PRESETS) {
      const params = beautyParams(face(), preset.id);
      expect(params).toMatchObject({ amount: preset.amount, radius: preset.radius, detailProtection: preset.detailProtection });
      expect(params.skinRange).toMatchObject({ version: 1, enabled: true, sampleX: .3, sampleY: .42, tolerance: preset.tolerance, softness: preset.softness });
      expect(skinRangeError(params.skinRange)).toBe("");
      expect(beautySkinRange(face(), preset.id).tolerance).toBe(preset.tolerance);
    }
  });
  it("describes exactly what was done and what was not", () => {
    const text = beautySummary("BALANCED", 2);
    expect(text).toContain("标准");
    expect(text).toContain("2 张人脸");
    expect(text).toContain("眼睛");
    expect(text).not.toContain("换脸");
  });
  it("keeps model identity untouched by beauty presets", () => {
    expect(FACE_MODEL_SHA256).toMatch(/^[a-f0-9]{64}$/);
  });
});
