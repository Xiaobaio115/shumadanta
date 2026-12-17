import { describe, expect, it } from "vitest";
import { appendBrushSample } from "../src/domain/brush-path";
import { strokeCoverage } from "../src/domain/brush";
import type { BrushStroke } from "../src/api/types";
type Point = BrushStroke["points"][number];
const compact = (points: Point[]) => points.reduce(appendBrushSample, [] as Point[]);
describe("straight brush sampling", () => {
  it("keeps a thousand forward samples within the stroke budget and keeps exact endpoints", () => {
    const points: Point[] = Array.from({length: 1001}, (_, i) => [.1 + i / 1250, .4]);
    expect(compact(points)).toEqual([points[0], points.at(-1)]);
  });
  it("preserves turns and reversal extrema, including a return to the start", () => {
    const points: Point[] = [[.1,.1],[.3,.1],[.6,.1],[.4,.1],[.1,.1],[.1,.4],[.3,.4]];
    expect(compact(points)).toEqual([[.1,.1],[.6,.1],[.1,.1],[.1,.4],[.3,.4]]);
  });
  it("does not progressively flatten a shallow curve or a narrow zigzag", () => {
    const curve: Point[] = Array.from({length: 240}, (_, i) => [i / 250, .3 + (i / 250) ** 2 * .0001]);
    expect(compact(curve)).toEqual(curve);
    const zigzag: Point[] = Array.from({length: 240}, (_, i) => [i / 250, .3 + i % 2 * .000001]);
    expect(compact(zigzag)).toEqual(zigzag);
  });
  it.each([0, .45, 1])("retains the raster footprint, including retracing, hardness=%s", hardness => {
    const points: Point[] = Array.from({length: 401}, (_, i) => [.1 + i / 500, .3]);
    points.push([.5,.3],[.5,.7],[.2,.7]);
    const stroke: BrushStroke = { mode: "ERASE", radius: .037, hardness, opacity: .4, points };
    const before = strokeCoverage(stroke, 160, 240, 2 / 3);
    const after = strokeCoverage({...stroke, points:compact(points)}, 160, 240, 2 / 3);
    expect(after).toEqual(before);
  });
  it("keeps distinct tiny displacements and leaves inputs immutable", () => {
    const points: Point[] = [[.1,.2]];
    expect(appendBrushSample(points,[.1+1e-9,.2])).toHaveLength(2);
    expect(points).toEqual([[.1,.2]]);
    expect(appendBrushSample(points,[.1,.2])).toBe(points);
  });
});
