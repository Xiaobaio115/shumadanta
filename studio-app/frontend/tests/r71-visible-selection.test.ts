import { describe, expect, it } from "vitest";
import { applyStroke, visibleStrokeMode } from "../src/domain/brush";
import { sampleAlpha, writeAlphaInspection, type AlphaGrid } from "../src/domain/alpha-inspection";

const grid = (inverted = false): AlphaGrid => ({
  source: Uint8ClampedArray.from([255, 128, 0, 255, 17, 23, 12, 0, 60, 40, 20, 128, 15, 20, 40, 255]),
  weights: Float32Array.of(.25, 1, .75, .5), width: 2, height: 2, inverted,
});

describe("R71 visible selection edits", () => {
  for (const inverted of [false, true]) {
    for (const erase of [false, true]) {
      it(`inverted=${inverted}, erase=${erase} affects the visible mask even at partial opacity`, () => {
        const g = grid(inverted);
        const before = sampleAlpha(g, .25, .25)!;
        const mode = visibleStrokeMode(erase, inverted);
        applyStroke(g.weights, { mode, radius: .2, hardness: 1, points: [[.25,.25]], opacity:.5 }, 2, 2);
        expect(sampleAlpha(g,.25,.25)).toBe(erase ? before * .5 : before + (1 - before) * .5);
        expect(g.weights.slice(1)).toEqual(grid().weights.slice(1));
      });
    }
    it(`reads the matte before display quantization, inverted=${inverted}`, () => {
      const g = grid(inverted), out = new Uint8ClampedArray(16);
      writeAlphaInspection(out, g.source, g.weights, inverted, "matte");
      for (const [i,x,y] of [[0,0,0],[1,1,0],[2,.1,.5],[3,1,1]] as const)
        expect(Math.round(255 * sampleAlpha(g,x,y)!)).toBe(out[4*i]);
      expect(sampleAlpha(g,.5,.1)).toBe(0);
      expect(sampleAlpha(g,0,1)).toBe((inverted ? .25 : .75) * 128 / 255);
    });
  }
  it("maps the panned high zoom grid and excludes the next pixel", () => {
    const g = { ...grid(), rect:{left:.25, top:.5, right:.75, bottom:1} };
    expect(sampleAlpha(g,.25,.5)).toBe(.25);
    expect(sampleAlpha(g,.5,1)).toBe(.5);
    expect(sampleAlpha(g,.75,.6)).toBeNull();
    expect(sampleAlpha(g,.5,.49)).toBeNull();
    expect(sampleAlpha(g,1,1)).toBeNull();
  });
  it("does not invent readings for hidden or invalid grids", () => {
    expect(sampleAlpha(null,0,0)).toBeNull();
    expect(sampleAlpha({...grid(), width:8},0,0)).toBeNull();
    for (const n of [NaN, Infinity, -.01, 1.01]) {
      expect(sampleAlpha(grid(),n,.5)).toBeNull();
      expect(sampleAlpha(grid(),.5,n)).toBeNull();
    }
  });
});
