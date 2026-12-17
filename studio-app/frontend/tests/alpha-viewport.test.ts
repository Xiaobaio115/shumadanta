import { describe, expect, it } from "vitest";
import type { AlphaMask } from "../src/api/types";
import { transformedAlpha } from "../src/domain/alpha-transform";
import fixture from "./fixtures/alpha-fine-worker.json";

// Frozen results from studio_worker.imaging.mask_weights, not the frontend sampler.
// The fixture records the hashes of both Worker implementations used to generate it.
describe("source-grid alpha viewport sampling", () => {
  it.each(fixture.cases)("matches Worker $name for a whole frame and an offset tile", sample => {
    const seed = Float32Array.from(sample.seed, v => v / 255), before = seed.slice();
    const mask = sample.mask as AlphaMask, {width,height} = fixture;
    const full = transformedAlpha(seed,width,height,mask,width/height,
      {x:0,y:0,width:1,height:1,outputWidth:width,outputHeight:height});
    const tile = transformedAlpha(seed,width,height,mask,width/height,
      {x:4/width,y:1/height,width:9/width,height:7/height,outputWidth:9,outputHeight:7});
    expect(full.length).toBe(width*height); expect(tile.length).toBe(9*7);
    for(let i=0;i<full.length;i++) expect(full[i]).toBeCloseTo(sample.weights[i]!,6);
    for(let y=0;y<7;y++) for(let x=0;x<9;x++) expect(tile[y*9+x]).toBeCloseTo(sample.weights[(y+1)*width+x+4]!,6);
    expect(seed).toEqual(before);
  });
  it("samples a large source viewport directly without allocating the source frame", () => {
    // 20x12 guide, 20000x12000 source; one visible source pixel at a time.
    const sample=fixture.cases[0]!,seed=new Float32Array(240).fill(1);
    const at=(x:number,y:number)=>transformedAlpha(seed,20,12,sample.mask as AlphaMask,20/12,
      {x:x/20000,y:y/12000,width:1/20000,height:1/12000,outputWidth:1,outputHeight:1});
    expect([...at(6500,1500)]).toEqual([0]);
    expect([...at(10000,6000)]).toEqual([1]);
  });
  it("uses source aspect and viewport centres even when the output grid is reduced", () => {
    const sample=fixture.cases[0]!,seed=new Float32Array(240).fill(1);
    const actual=transformedAlpha(seed,20,12,sample.mask as AlphaMask,20/12,
      {x:1/20,y:0,width:18/20,height:1,outputWidth:6,outputHeight:4});
    // Every third source pixel: centres at x=2,5,...,17 and y=1,4,7,10.
    const expected=Array.from({length:4},(_,y)=>Array.from({length:6},(_,x)=>sample.weights[(3*y+1)*20+3*x+2]!)).flat();
    expect([...actual]).toEqual(expected);
  });
});
