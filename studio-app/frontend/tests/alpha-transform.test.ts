import { describe, expect, it } from "vitest";
import type { AlphaMask, BrushStroke } from "../src/api/types";
import { moveAlpha, alphaStroke, translatedAlpha } from "../src/domain/alpha-transform";
import { alphaGuideRecipe } from "../src/domain/alpha-refine";
import { maskError } from "../src/domain/mask-validation";
import { defaultRecipe } from "../src/domain/recipe";
const stroke: BrushStroke = {mode:"ADD",radius:.1,hardness:1,opacity:1,points:[[.1,.2]]};
const mask = (): AlphaMask => ({kind:"ALPHA",version:2,classes:["HAIR"],feather:.01,inverted:true,strokes:[structuredClone(stroke)]});
describe("model mask translation", () => {
  it("upgrades atomically while preserving local paths, feather and inversion", () => {
    const source=mask(), before=structuredClone(source), result=moveAlpha(source,{x:.1,y:.2},{x:.4,y:.6});
    expect(result.version).toBe(3); expect(result.offsetX).toBeCloseTo(.3); expect(result.offsetY).toBeCloseTo(.4);
    expect(result.strokes).toEqual(source.strokes); expect(result.inverted).toBe(true); expect(result.classes).toEqual(["HAIR"]);
    expect(source).toEqual(before); expect(maskError(result)).toBe("");
  });
  it("clips translation, not path points, so moving back recovers data", () => {
    const source=mask(); const moved=moveAlpha(source,{x:0,y:0},{x:4,y:-4});
    expect([moved.offsetX,moved.offsetY]).toEqual([1,-1]);
    const back=moveAlpha(moved,{x:0,y:0},{x:-1,y:1}); expect(back.strokes).toEqual(source.strokes);
    expect([back.offsetX,back.offsetY]).toEqual([0,0]);
  });
  it.each([0,NaN,Infinity])("does not create a new version on no-op or invalid displacement %s", x=> {
    const source=mask(); expect(moveAlpha(source,{x:0,y:0},{x,y:0})).toBe(source);
  });
  it("stores new repairs relative to the moved model, including beyond the old frame",()=>{
    const moved=moveAlpha(mask(),{x:0,y:0},{x:.8,y:-.8});
    const local=alphaStroke(moved,stroke,-1); expect(local.points[0]![0]).toBeCloseTo(-.7);
    expect(alphaStroke(moved,local,1).points[0]![0]).toBeCloseTo(.1);
    moved.strokes=[local]; expect(maskError(moved)).toBe("");
    expect(maskError({...moved,version:2,offsetX:undefined,offsetY:undefined})).not.toBe("");
  });
  it.each([NaN,Infinity,-1.001,1.001,".2",null])("rejects invalid offset %s",value=>{
    const moved=moveAlpha(mask(),{x:0,y:0},{x:.2,y:0}); expect(maskError({...moved,offsetX:value})).not.toBe("");
  });
  it("rejects missing v3 coordinates and coordinates on older contracts",()=>{
    const moved=moveAlpha(mask(),{x:0,y:0},{x:.2,y:0}); delete moved.offsetY; expect(maskError(moved)).not.toBe("");
    expect(maskError({...mask(),offsetX:0,offsetY:0})).not.toBe("");
  });
  it("translates the guide on release while keeping repairs and inversion separate",()=>{
    const moved=moveAlpha(mask(),{x:0,y:0},{x:.2,y:0});
    const guide=alphaGuideRecipe(defaultRecipe(),moved).localAdjustments[0]!.mask;
    expect(guide).toMatchObject({version:3,offsetX:.2,offsetY:0,strokes:[],inverted:false});
  });
  it("shifts weights with zero fill, without wrap or edge smearing",()=>{
    const seed=new Float32Array([0,1,.5,0, 1,0,.5,1]);
    expect([...translatedAlpha(seed,4,2,.25,0)]).toEqual([0,0,1,.5,0,1,0,.5]);
    expect([...translatedAlpha(seed,4,2,-.25,0)]).toEqual([1,.5,0,0,0,.5,1,0]);
    expect([...translatedAlpha(seed,4,2,1,0)]).toEqual(Array(8).fill(0));
    expect([...seed]).toEqual([0,1,.5,0,1,0,.5,1]);
  });
  it("interpolates fractional pixels and keeps each row independent",()=>{
    expect([...translatedAlpha(new Float32Array([0,1,0,1]),2,2,.25,0)]).toEqual([0,.5,0,.5]);
  });
});
