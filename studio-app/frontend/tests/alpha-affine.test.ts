import { describe, expect, it } from "vitest";
import type { AlphaMask, BrushStroke } from "../src/api/types";
import { affineAlpha, moveAlpha, alphaStroke, transformedAlpha, translatedAlpha } from "../src/domain/alpha-transform";
import { alphaGuideRecipe } from "../src/domain/alpha-refine";
import { maskError } from "../src/domain/mask-validation";
import { defaultRecipe } from "../src/domain/recipe";
const mask = (): AlphaMask => ({kind:"ALPHA",version:4,classes:["HAIR"],feather:.01,inverted:false,offsetX:.2,offsetY:-.1,scale:.25,rotation:83,strokes:[]});
const stroke: BrushStroke = {mode:"ADD",radius:.1,hardness:1,opacity:1,points:[[.1,.2],[.7,.9]]};
describe("affine model mask", () => {
  it.each([.01,.4,1,2.5,100])("repairs round trip through physical-pixel transforms at aspect %s", aspect => {
    for (const scale of [.25,1,4]) for (const rotation of [-180,-77,0,90,180]) {
      const m={...mask(),scale,rotation}; const local=alphaStroke(m,stroke,-1,aspect); const visible=alphaStroke(m,local,1,aspect);
      visible.points.forEach((p,i)=>p.forEach((v,j)=>expect(v).toBeCloseTo(stroke.points[i]![j]!,10)));
      expect(visible.radius).toBeCloseTo(stroke.radius,14); expect(maskError({...m,strokes:[local]})).toBe("");
    }
  });
  it("rotation on a wide source keeps geometry in actual pixel space", () => {
    const seed=new Float32Array(100*60); for(let y=20;y<30;y++) for(let x=60;x<70;x++) seed[y*100+x]=1;
    const result=transformedAlpha(seed,100,60,{...mask(),scale:1,rotation:90,offsetX:0,offsetY:0});
    for(let y=0;y<60;y++) for(let x=0;x<100;x++) expect(result[y*100+x]).toBeCloseTo(y>=40&&y<50&&x>=50&&x<60?1:0,6);
  });
  it.each([[90,83,583],[-90,84,584]])("quarter turn %s has stable half-open source edges", (rotation,first,last) => {
    const actual=transformedAlpha(new Float32Array(1000*667).fill(1),1000,667,{...mask(),scale:.5,rotation,offsetX:0,offsetY:0});
    const expected=new Float32Array(1000*667);
    for(let y=first!;y<last!;y++) expected.fill(1,y*1000+333,y*1000+667);
    // One exact scan keeps this 667k-pixel assertion independent of matcher serialization cost.
    expect(actual.length).toBe(expected.length);
    const firstMismatch=actual.findIndex((value,index)=>!Object.is(value,expected[index]));
    expect(firstMismatch, `first pixel mismatch at ${firstMismatch}`).toBe(-1);
  });
  it("identity uses existing translation and seed remains unchanged", () => {
    const seed=Float32Array.from({length:70},(_,i)=>i/70), before=seed.slice(); const m={...mask(),scale:1,rotation:0};
    expect(transformedAlpha(seed,10,7,m)).toEqual(translatedAlpha(seed,10,7,.2,-.1)); expect(seed).toEqual(before);
  });
  it("upgrades atomically and moving preserves affine data and repairs", () => {
    const old:AlphaMask={kind:"ALPHA",version:2,classes:[],feather:0,inverted:true,strokes:[stroke]};
    const next=affineAlpha(old,1.5,33); expect(next.version).toBe(4); expect(maskError(next)).toBe("");
    const moved=moveAlpha(next,{x:0,y:0},{x:.3,y:-.4}); expect(moved).toMatchObject({version:4,scale:1.5,rotation:33,offsetX:.3,offsetY:-.4,strokes:[stroke]}); expect(old.version).toBe(2);
    expect(affineAlpha(next,1.5,33)).toBe(next); expect(affineAlpha(next,0,33)).toBe(next);
  });
  it("neutral seed never bakes a transform that could clip recoverable content", () => {
    const m=mask(), guide=alphaGuideRecipe(defaultRecipe(),m); expect(guide.localAdjustments[0]!.mask).toEqual({kind:"ALPHA",version:1,classes:["HAIR"],inverted:false,feather:.01});
    expect(alphaGuideRecipe(defaultRecipe(),{...m,scale:4,rotation:-120,offsetX:-.8})).toEqual(guide);
  });
  it("strictly rejects invalid version fields and ranges", () => {
    for(const key of ["scale","rotation","offsetX","offsetY","strokes"]) {const m:any=mask(); delete m[key]; expect(maskError(m)).not.toBe("");}
    for(const value of [NaN,Infinity,null,true,"1",.24,4.01]) expect(maskError({...mask(),scale:value})).not.toBe("");
    for(const value of [NaN,Infinity,null,true,"1",-181,181]) expect(maskError({...mask(),rotation:value})).not.toBe("");
    expect(maskError({...mask(),version:3})).not.toBe("");
  });
});
