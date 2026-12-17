import { describe, expect, it } from "vitest";
import { defaultSkinRange, skinRangeError } from "../src/domain/skin-range";
import { localLayersError } from "../src/domain/mask-validation";
import { defaultRetouch } from "../src/domain/recipe";
import type { LocalRetouch } from "../src/api/types";
const layer = (): LocalRetouch => ({ id: "skin", kind: "LOCAL_RETOUCH", version: 1, enabled: true, params: defaultRetouch(), mask: { kind: "RADIAL", x1: .2, y1: .1, x2: .6, y2: .8, feather: .5, inverted: false } });
describe("R10 skin sampling contract", () => {
  it("keeps legacy defaults and recipes unchanged until opt in", () => { const l=layer(), before=JSON.stringify(l); expect(l.params).not.toHaveProperty("skinRange"); expect(localLayersError([l])).toBe(""); expect(JSON.stringify(l)).toBe(before); });
  it("places an editable sample within each face frame and supports brush", () => { const l=layer(), r=defaultSkinRange(l.mask); expect(r.sampleX).toBeCloseTo(.32); expect(r.sampleY).toBeCloseTo(.534); expect(skinRangeError(r)).toBe(""); expect(defaultSkinRange({kind:"BRUSH",version:1,inverted:false,strokes:[]}).sampleX).toBe(.5); });
  it("preserves independent sample positions through serialization", () => { const a=layer(); a.params.skinRange=defaultSkinRange(a.mask); const b=structuredClone(a); b.id="second"; b.params.skinRange!.sampleX=.8; expect(localLayersError([a,b])).toBe(""); expect(a.params.skinRange.sampleX).not.toBe(b.params.skinRange!.sampleX); expect(JSON.parse(JSON.stringify(b)).params.skinRange).toEqual(b.params.skinRange); });
  it.each([null,[],{}, {version:1,enabled:true,sampleX:0,sampleY:1,tolerance:.08}, {version:1,enabled:true,sampleX:0,sampleY:1,tolerance:.08,softness:.5,extra:0}])("rejects malformed complete object %j", bad => { const l=layer(); (l.params as any).skinRange=bad; expect(localLayersError([l])).not.toBe(""); });
  it.each([["sampleX",-.01],["sampleY",1.01],["sampleX",NaN],["tolerance",0],["tolerance",.301],["softness",0],["softness",1.01],["tolerance",true],["sampleX","0.5"],["version",2],["enabled",1]])("strictly validates disabled values: %s %s",(key,v)=>{const r:any={...defaultSkinRange(layer().mask),enabled:false};r[key as string]=v;expect(skinRangeError(r)).not.toBe("");});
  it("accepts boundary values and a valid disabled setting",()=>{expect(skinRangeError({version:1,enabled:false,sampleX:0,sampleY:1,tolerance:.01,softness:.05})).toBe(""); expect(skinRangeError({version:1,enabled:true,sampleX:1,sampleY:0,tolerance:.3,softness:1})).toBe("");});
});
