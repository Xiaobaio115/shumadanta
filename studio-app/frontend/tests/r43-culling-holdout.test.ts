import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FaceDetection } from "../src/api/types";
import { reviewFaces } from "../src/domain/culling-faces";
import { blinkLabels, reviewBlinkPair } from "../src/domain/culling-expression";

const bytes = readFileSync(fileURLToPath(new URL("../../verification/r43-culling-signals/fixture.json", import.meta.url)));
expect(createHash("sha256").update(bytes).digest("hex")).toBe("61747ce92d03bd6ac6f9cea1dba75a326a7217ef59acd535cd4d7ecdcd851bb6");
const fixture = JSON.parse(bytes.toString()) as {
  samples: { file: string; metrics: { faceDetection: FaceDetection } }[];
  labels: { file: string; target: string; region: [number, number, number, number]; eyes: string[] }[];
};
function reviews(file: string) {
  const detection = fixture.samples.find(s => s.file === file)!.metrics.faceDetection;
  const before = JSON.stringify(detection);
  const result = reviewFaces(detection, detection);
  expect(JSON.stringify(detection)).toBe(before);
  return result;
}

describe("R43 eye signals after source-disjoint pilot exposed an open-eye false positive", () => {
  it("does not classify a smiling person with visible open eyes as CLOSED", () => {
    const result = reviews("obama-open.jpg")[0]!;
    expect(result.expression.eyes.map(e => e.hint)).toEqual(["NARROW_SIGNAL", "NARROW_SIGNAL"]);
    expect(blinkLabels.NARROW_SIGNAL).toContain("开合偏小");
    expect(blinkLabels.NARROW_SIGNAL).not.toContain("闭眼");
    expect(result.eyes.every(e => e.ratio !== null)).toBe(true);
  });
  it.each(["john-wall.jpg", "conductor.jpg"])("preserves strong closure signals in %s", file => {
    expect(reviews(file)[0]!.expression.eyes.map(e => e.hint)).toEqual(["CLOSED", "CLOSED"]);
  });
  it("does not downgrade a strong eye merely because the other eye is weak", () => {
    expect(reviewBlinkPair([{blink:.8, ratio:.1, wide:.01},{blink:.25, ratio:.19, wide:.01}]))
      .toEqual(["CLOSED", "NARROW_SIGNAL"]);
  });
  it("preserves uncertainty behind mirrored sunglasses", () => {
    expect(reviews("mirrored.jpg")[0]!.expression.eyes.map(e => e.hint)).toEqual(["OPEN_SIGNAL", "OPEN_SIGNAL"]);
    expect(reviews("sunglasses-bw.jpg")[0]!.expression.eyes.map(e => e.hint)).toEqual(["UNCERTAIN", "UNCERTAIN"]);
  });
  it("withholds a tilted profile that passed the image-horizontal pose gate", () => {
    const result = reviews("andy.jpg")[0]!;
    expect(result.expression.eyes.map(e => e.hint)).toEqual(["UNCERTAIN", "UNCERTAIN"]);
    expect(result.eyes.every(e => e.ratio === null)).toBe(true);
    expect(result.mouthRatio).toBeNull();
  });
  // These are observed regression counts, not a relaxed quality acceptance gate.
  // Frozen labels stay intact: one genuinely closed eye is now an explicit miss.
  it("reports all frozen foreground labels including UNKNOWN without relabelling misses", () => {
    const counts = {closed:0, closedFlagged:0, open:0, falseClosed:0, unknown:0, closedOnUnknown:0};
    for (const label of fixture.labels) {
      const detection = fixture.samples.find(s => s.file === label.file)!.metrics.faceDetection;
      const [x1,y1,x2,y2] = label.region;
      const matches = detection.faces.filter(f => f.x+f.width/2 >= x1 && f.x+f.width/2 <= x2 && f.y+f.height/2 >= y1 && f.y+f.height/2 <= y2);
      expect(matches).toHaveLength(1);
      const face = reviews(label.file).find(f => f.id === matches[0]!.id)!;
      label.eyes.forEach((truth,i) => {
        const closed = face.expression.eyes[i]!.hint === "CLOSED";
        if (truth === "CLOSED") {counts.closed++; if (closed) counts.closedFlagged++;}
        else if (truth === "OPEN") {counts.open++; if (closed) counts.falseClosed++;}
        else {counts.unknown++; if (closed) counts.closedOnUnknown++;}
      });
    }
    expect(counts).toEqual({closed:6, closedFlagged:5, open:10, falseClosed:0, unknown:6, closedOnUnknown:0});
  });
});
