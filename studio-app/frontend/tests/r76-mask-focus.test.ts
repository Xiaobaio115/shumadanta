import { describe, expect, it } from "vitest";
import { shapeBounds, rasterBounds, maskViewport } from "../src/domain/mask-focus";
import { brushWeights } from "../src/domain/brush";
import type { BrushStroke } from "../src/api/types";

const stage = { width: 828, height: 538 }, image = { width: 1600, height: 1000 };
const small = { left: .7, top: .1, right: .9, bottom: .3 };
describe("professional mask framing", () => {
  it("keeps the editable ellipse when inverted", () => {
    expect(shapeBounds({kind:"RADIAL",x1:.7,y1:.1,x2:.9,y2:.3,feather:.2,inverted:true})).toEqual(small);
  });
  it("uses the entire contour, independent of the hole or start vertex", () => {
    expect(shapeBounds({kind:"POLYGON",version:2,feather:0,inverted:false,points:[[.8,.3],[.7,.1],[.9,.1]],
      holes:[[[.79,.15],[.81,.15],[.8,.2]]]})).toEqual(small);
  });
  it("handles a reversed vertical gradient", () => {
    const box = shapeBounds({kind:"LINEAR",x1:.5,y1:.9,x2:.5,y2:.1,feather:0,inverted:false});
    expect(maskViewport(box,image,stage,1)).toEqual({fixedScale:.5,pan:{x:0,y:0}});
  });
  it.each([1,1.25,2])("centres an off-axis mask at density %s with margin", d => {
    const {fixedScale,pan} = maskViewport(small,image,stage,d)!;
    expect(fixedScale / d).toBeCloseTo(2);
    expect(pan.x).toBeCloseTo(-960); expect(pan.y).toBeCloseTo(600);
  });
  it("keeps the full matte in the window and caps tiny selections", () => {
    expect(maskViewport({left:0,right:1,top:0,bottom:1},image,stage,2)?.fixedScale).toBe(1);
    expect(maskViewport({...small,right:.7001,bottom:.1001},image,stage,2)?.fixedScale).toBe(30);
  });
  it("rejects stale dimensions, empty masks and invalid points", () => {
    expect(maskViewport(small,image,{width:0,height:500},1)).toBeNull();
    expect(maskViewport({...small,left:NaN},image,stage,1)).toBeNull();
    expect(maskViewport(null,image,stage,1)).toBeNull();
    expect(rasterBounds(new Float32Array(8),3,2)).toBeNull();
    expect(rasterBounds(new Float32Array(6),3,2)).toBeNull();
  });
  it("finds faint edges but excludes invisible source pixels and model haze", () => {
    const source = new Uint8ClampedArray(32).fill(255); source[3]=0;
    const grid = new Float32Array([1,0,.001,0,0,0,.05,.03]);
    expect(rasterBounds(grid,4,2,source)).toEqual({left:.5,right:1,top:.5,bottom:1});
    expect(grid[0]).toBe(1);
  });
  it("uses the surviving stroke, excluding the erased part", () => {
    const stroke: BrushStroke = {mode:"ADD",radius:.08,hardness:1,opacity:1,points:[[.2,.5]]};
    const strokes: BrushStroke[] = [stroke,{...stroke,points:[[.8,.5]],opacity:.01},{...stroke,mode:"ERASE"}];
    const grid = brushWeights({kind:"BRUSH",version:1,inverted:false,strokes},100,100);
    expect(rasterBounds(grid,100,100)).toEqual({left:.72,right:.88,top:.42,bottom:.58});
  });
});
