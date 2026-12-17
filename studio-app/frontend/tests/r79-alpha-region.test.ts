import { describe, expect, it } from "vitest";
import { inspectRegion, probeBox, sampleAlpha, writeAlphaInspection, type AlphaGrid } from "../src/domain/alpha-inspection";
import { useCanvasView } from "../src/stores/canvas-view";
import { useWorkspace } from "../src/stores/workspace";
import { setupR7 } from "./r7.fixture";

setupR7();
const full = { left: 0, top: 0, right: 1, bottom: 1 };
function grid(inverted = false): AlphaGrid {
  const source = new Uint8ClampedArray(32);
  [255, 255, 255, 0, 128, 255, 255, 255].forEach((v,i) => { source[i * 4 + 3] = v; });
  const weights = Float32Array.from([0, .5, 1, 1, 1, .001, .999, .25]);
  return { width: 4, height: 2, source, weights, inverted };
}

describe("studio preview edge inspection", () => {
  it.each([false, true])("matches effective matte and readout, inverted=%s", inverted => {
    const g = grid(inverted), source = g.source.slice(), weights = g.weights.slice();
    const matte = new Uint8ClampedArray(32), marked = new Uint8ClampedArray(32);
    writeAlphaInspection(matte, g.source, g.weights, inverted, "matte");
    writeAlphaInspection(marked, g.source, g.weights, inverted, "partial");
    const levels = inverted ? [255,128,0,0,0,255,0,191] : [0,128,255,0,128,0,255,64];
    levels.forEach((n,i) => {
      expect(matte[i*4]).toBe(n);
      expect(Math.round(sampleAlpha(g, (i%4+.5)/4, (Math.floor(i/4)+.5)/2)! * 255)).toBe(n);
      expect([...marked.slice(i*4,i*4+4)]).toEqual(n && n < 255 ? [255,139,32,255] : [n,n,n,255]);
    });
    expect(inspectRegion(g,full)).toEqual({ samples:8, nonzero:inverted ? 4 : 5, partial:inverted ? 2 : 3 });
    expect(g.source).toEqual(source); expect(g.weights).toEqual(weights);
  });
  it("handles reverse drags and counts a boundary centre once", () => {
    const a = {x:.125,y:.25}, b = {x:.625,y:.75};
    expect(probeBox(b,a)).toEqual(probeBox(a,b));
    expect(inspectRegion(grid(),probeBox(b,a)!)).toEqual({samples:2,nonzero:1,partial:1});
    expect(inspectRegion(grid(),{...full,right:.01})).toEqual({samples:0,nonzero:0,partial:0});
  });
  it("uses the fine viewport coordinates and refuses partial or missing grids", () => {
    const g = {...grid(),rect:{left:.25,top:.5,right:.75,bottom:1}};
    expect(inspectRegion(g,{...g.rect,right:.5,bottom:.75})).toEqual({samples:2,nonzero:1,partial:1});
    expect(inspectRegion(g,full)).toBeNull();
    expect(inspectRegion(null,full)).toBeNull();
    expect(inspectRegion({...g,height:3},g.rect)).toBeNull();
    expect(inspectRegion({...g,source:new Uint8ClampedArray(0)},g.rect)).toBeNull();
  });
  it.each([NaN, Infinity, -.1, 1.1, 0])("rejects invalid or empty bounds %s", x => {
    expect(probeBox({x,y:1},{x:0,y:0})).toBeNull();
    expect(inspectRegion(grid(),{...full,right:x})).toBeNull();
  });
  it("keeps both studio choices out of creative mode", () => {
    const ws = useWorkspace(), view = useCanvasView();
    ws.setMode("studio"); view.setAlphaInspection("partial"); view.setBrushInspection("partial");
    expect(view.alphaInspection).toBe("partial"); expect(view.brushInspection).toBe("partial");
    ws.setMode("creative"); expect(view.alphaInspection).toBe("overlay"); expect(view.brushInspection).toBe("overlay");
    ws.setMode("studio"); expect(view.alphaInspection).toBe("partial");
  });
});
