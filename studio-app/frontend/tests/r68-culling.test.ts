import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FaceDetection } from "../src/api/types";
import { blinkLabels } from "../src/domain/culling-expression";
import { eyeReviewText, reviewFaces, type FaceReview } from "../src/domain/culling-faces";
import { faceReviewDetection } from "./culling-faces.fixture";
import { rotateReviewGeometry } from "./culling-roll.fixture";

const risks = (r: FaceReview) => r.eyes.map(e => e.profileRisk);
const messages = (r: FaceReview) => r.eyes.map((e, i) => eyeReviewText(e, r.expression.eyes[i]!.hint));
const review = (v: FaceDetection) => reviewFaces(v, v)[0]!;
function profile(noseX = 360, leftWidth = 25, rightWidth = 50) {
  const value = faceReviewDetection(.1);
  const mesh = value.faces[0]!.mesh!;
  mesh[1] = [noseX / 1000, .5125];
  for (const [cx, width, a, b] of [[400, leftWidth, 33, 133], [600, rightWidth, 362, 263]]) {
    mesh[a] = [(cx - width / 2) / 1000, .4375];
    mesh[b] = [(cx + width / 2) / 1000, .4375];
  }
  return value;
}

describe("side-specific pose risk only explains withheld measurements", () => {
  it.each([0, 45, -60, 120, -135, 180])("keeps the model side through %s degrees of roll", angle => {
    const v = rotateReviewGeometry(profile(), angle);
    const before = structuredClone(v);
    const r = review(v);
    expect(risks(r)).toEqual(Math.abs(angle) > 90 ? [false, true] : [true, false]);
    expect(r.eyes.every(e => e.ratio === null)).toBe(true);
    expect(r.expression.eyes.every(e => e.hint === "UNAVAILABLE")).toBe(true);
    expect(messages(r).filter(t => t.includes("侧脸"))).toHaveLength(1);
    expect(v).toEqual(before);
  });
  it.each([
    [360, 25, 50, true, false], [640, 50, 25, false, true],
    [360, 36, 50, false, false], [360, 50, 25, false, false],
    [500, 25, 50, false, false], [400, 25, 50, false, false],
    [600, 50, 25, false, false], [360, 11, 50, false, false],
    [360, 0, 50, false, false], [360, 100, 210, false, false],
  ] as const)("checks nose %s and eye spans %s / %s", (nose, l, r, left, right) => {
    expect(risks(review(profile(nose, l, r)))).toEqual([left, right]);
  });
  it("does not name a side on a clipped face or coincident eyes", () => {
    const v = profile();
    v.faces[0]!.x = 0;
    expect(risks(review(v))).toEqual([false, false]);
    const overlap = profile();
    const mesh = overlap.faces[0]!.mesh!;
    mesh[362] = [.375, .4375]; mesh[263] = [.425, .4375];
    expect(risks(review(overlap))).toEqual([false, false]);
  });
  it("never overwrites strong or weak closure text even with a conflicting risk flag", () => {
    const eye = review(profile()).eyes[0]!;
    expect(eye.profileRisk).toBe(true);
    for (const hint of ["CLOSED", "NARROW_SIGNAL"] as const)
      expect(eyeReviewText(eye, hint)).toEqual(blinkLabels[hint]);
  });
  it("keeps legacy geometry and low blink separate from visible eye state", () => {
    const r = review(faceReviewDetection());
    expect(messages(r)).toEqual(["测得眼睑间距，睁闭需看原图", "测得眼睑间距，睁闭需看原图"]);
    expect(blinkLabels.OPEN).toBe(blinkLabels.OPEN_SIGNAL);
    expect(blinkLabels.OPEN_SIGNAL).toMatch(/^睁闭待核实/);
  });
});

const samples = ["r31-quality/landmarks.json", "r43-culling-signals/fixture.json"].flatMap(path => {
  const data = readFileSync(new URL(`../../verification/${path}`, import.meta.url), "utf8");
  return JSON.parse(data).samples as { file: string; metrics: { faceDetection: FaceDetection } }[];
});
function real(file: string, id = "face-1") {
  const d = samples.find(s => s.file === file)!.metrics.faceDetection;
  return reviewFaces(d, d).find(r => r.id === id)!;
}

describe("frozen real-photo counterexamples", () => {
  it.each([["singer.jpg", 1], ["andy.jpg", 0]] as const)("explains only the far side of %s", (file, index) => {
    const r = real(file);
    expect(messages(r)[index]).toContain("可能遮挡");
    expect(messages(r)[index]).toContain(blinkLabels.UNCERTAIN);
    expect(messages(r)[1-index]).toBe(blinkLabels.UNCERTAIN);
    expect(r.expression.eyes.map(e => e.hint)).toEqual(["UNCERTAIN", "UNCERTAIN"]);
    expect(r.mouthRatio).toBeNull();
  });
  it.each([["group-four.jpg", "face-3"], ["mirrored.jpg", "face-1"]])("does not claim lens detection on %s", (file, id) => {
    const r = real(file, id);
    expect(risks(r)).toEqual([false, false]);
    expect(messages(r)).toEqual([blinkLabels.OPEN_SIGNAL, blinkLabels.OPEN_SIGNAL]);
    expect(r.caution).toContain("反光或遮挡可能");
    expect(r.caution).toContain("不能确认睁眼");
    expect(messages(r)).toEqual(messages(real("harris-closed.jpg")));
  });
  it("applies the same pose guard through dark glasses without inferring openness", () => {
    const r = real("sunglasses-bw.jpg");
    expect(risks(r)).toEqual([true, false]);
    expect(r.eyes.every(e => e.state === "UNKNOWN")).toBe(true);
  });
});
