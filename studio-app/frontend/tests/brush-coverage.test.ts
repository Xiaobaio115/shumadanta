import { describe, expect, it } from "vitest";
import type { BrushMask, BrushStroke } from "../src/api/types";
import { brushCoverageAt } from "../src/domain/brush-coverage";

const dab = (changes: Partial<BrushStroke> = {}): BrushStroke => ({
  mode: "ADD", radius: 0.1, hardness: 1, opacity: 1, points: [[0.5, 0.5]], ...changes,
});
const brush = (...strokes: BrushStroke[]): BrushMask => ({
  kind: "BRUSH", version: 1, inverted: false, strokes,
});

describe("brushCoverageAt", () => {
  it("rejects invalid dimensions or coordinates, including for an inverted empty mask", () => {
    const mask = { ...brush(), inverted: true };
    for (const n of [0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(brushCoverageAt(mask, n, 5, 0, 0)).toBeNull();
      expect(brushCoverageAt(mask, 5, n, 0, 0)).toBeNull();
    }
    for (const n of [-Number.EPSILON, 1 + Number.EPSILON, NaN, Infinity, -Infinity]) {
      expect(brushCoverageAt(mask, 5, 5, n, 0)).toBeNull();
      expect(brushCoverageAt(mask, 5, 5, 0, n)).toBeNull();
    }
    expect(brushCoverageAt(mask, 1, 1, 1, 1)).toBe(1);
    expect(brushCoverageAt(brush(), 1, 1, 0, 0)).toBe(0);
  });

  it("floors each axis and maps the inclusive endpoints to source pixel centers", () => {
    const mask = brush(dab({ points: [[0.125, 0.25]] }), dab({ points: [[0.875, 0.75]], opacity: 0.5 }));
    expect(brushCoverageAt(mask, 4, 2, 0, 0)).toBe(1);
    expect(brushCoverageAt(mask, 4, 2, 0.24999, 0.49999)).toBe(1);
    expect(brushCoverageAt(mask, 4, 2, 0.25, 0)).toBe(0);
    expect(brushCoverageAt(mask, 4, 2, 0, 0.5)).toBe(0);
    expect(brushCoverageAt(mask, 4, 2, 0.75, 0.5)).toBe(0.5);
    expect(brushCoverageAt(mask, 4, 2, 1, 1)).toBe(0.5);
    expect(brushCoverageAt(brush(dab()), 1, 1, 0, 1)).toBe(1);
  });

  it("scales radius by the short side and distinguishes hard and feathered boundaries", () => {
    // Center (8.5, 4.5), radius 4 px, feather starts at 2 px.
    const soft = dab({ points: [[8.5 / 16, 4.5 / 8]], radius: 0.5, hardness: 0.5 });
    const mask = brush(soft);
    expect(brushCoverageAt(mask, 16, 8, 10 / 16, 0.5)).toBe(1);
    expect(brushCoverageAt(mask, 16, 8, 11 / 16, 0.5)).toBe(0.5);
    expect(brushCoverageAt(mask, 16, 8, 0.5, 1 / 8)).toBe(0.5);
    expect(brushCoverageAt(mask, 16, 8, 12 / 16, 0.5)).toBe(0);
    const hard = brush({ ...soft, hardness: 1 });
    expect(brushCoverageAt(hard, 16, 8, 12 / 16, 0.5)).toBe(1);
    expect(brushCoverageAt(hard, 16, 8, 13 / 16, 0.5)).toBe(0);
    expect(brushCoverageAt(brush({ ...soft, hardness: 0 }), 16, 8, 11 / 16, 0.5)).toBe(0.25);
  });

  it("counts a retraced path once per stroke and limits the projection to its endpoints", () => {
    const path = dab({ opacity: 0.5, points: [[0.25, 0.5], [0.75, 0.5], [0.75, 0.5], [0.25, 0.5]] });
    expect(brushCoverageAt(brush(path), 11, 5, 0.5, 0.5)).toBe(0.5);
    expect(brushCoverageAt(brush(path, path), 11, 5, 0.5, 0.5)).toBe(0.75);
    expect(brushCoverageAt(brush(path), 11, 5, 0, 0.5)).toBe(0);
    expect(brushCoverageAt(brush(path), 11, 5, 1, 0.5)).toBe(0);
    const repeated = dab({ points: [[0.5, 0.5], [0.5, 0.5], [0.5, 0.5]], opacity: 0.25 });
    expect(brushCoverageAt(brush(repeated), 11, 5, 0.5, 0.5)).toBe(0.25);
  });

  it("applies pending after committed strokes and inverts last without mutating inputs", () => {
    const erase = dab({ mode: "ERASE", opacity: 0.5 });
    const mask = { ...brush(erase, dab({ opacity: 0.75 }), dab({ opacity: 0 })), inverted: true };
    const before = structuredClone({ mask, erase });
    expect(brushCoverageAt(mask, 5, 5, 0.5, 0.5, null)).toBe(0.25);
    expect(brushCoverageAt(mask, 5, 5, 0.5, 0.5, erase)).toBe(0.625);
    expect(brushCoverageAt(mask, 5, 5, 0.5, 0.5, dab({ opacity: 0.5 }))).toBe(0.125);
    expect(brushCoverageAt(mask, 5, 5, 0.5, 0.5)).toBe(0.25);
    expect({ mask, erase }).toEqual(before);
  });

  it("matches every float32 value from the worker on a mixed 7 by 5 mask", () => {
    const mask = brush(
      dab({ radius: 0.42, hardness: 0.18, opacity: 0.71, points: [[0, 0.05], [0.92, 0.9], [0.33, 0.8], [0.33, 0.8]] }),
      dab({ mode: "ERASE", radius: 0.36, hardness: 0.27, opacity: 0.63, points: [[0.72, 0.04], [0.32, 1]] }),
    );
    const pending = dab({ radius: 0.33, hardness: 0.1, opacity: 0.41, points: [[0.75, 0.55]] });
    // Frozen from worker/studio_worker/masks.py with pending appended to strokes:
    // BrushMask(mask, 7, 5).weights(7, 5, 0, 5).tolist(). No Python needed at test time.
    const expected = [
      [0.7099999785423279, 0.6112304925918579, 0.3841269314289093, 0.11027565598487854, 0, 0, 0],
      [0.5492445230484009, 0.7099999785423279, 0.6211411952972412, 0.23088383674621582, 0.14909793436527252, 0.1306001842021942, 0],
      [0.2051158994436264, 0.43221941590309143, 0.4175260066986084, 0.26269999146461487, 0.4584091901779175, 0.5796883702278137, 0.25058528780937195],
      [0.09161916375160217, 0.3814586400985718, 0.25528979301452637, 0.22282221913337708, 0.5851290225982666, 0.7788122892379761, 0.5342100858688354],
      [0.09161916375160217, 0.26709914207458496, 0.248124897480011, 0.3819887936115265, 0.6760286092758179, 0.7099999785423279, 0.7099999785423279],
    ];
    const inverted = { ...mask, inverted: true };
    expected.forEach((row, j) => row.forEach((value, i) => {
      const x = (i + 0.5) / 7, y = (j + 0.5) / 5;
      expect(brushCoverageAt(mask, 7, 5, x, y, pending)).toBe(value);
      expect(brushCoverageAt(inverted, 7, 5, x, y, pending)).toBe(Math.fround(1 - value));
    }));
  });

  it("samples large source dimensions without allocating a raster", () => {
    const mask = brush(dab({ points: [[0, 0], [1, 1]] }));
    expect(brushCoverageAt(mask, 1_000_001, 500_001, 0.5, 0.5)).toBe(1);
    expect(brushCoverageAt(mask, 1_000_001, 500_001, 0, 1)).toBe(0);
  });
});
