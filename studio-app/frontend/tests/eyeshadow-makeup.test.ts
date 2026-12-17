import { describe, expect, it } from "vitest";
import { eyeshadowFace } from "./eyeshadow-makeup.fixture";
import { EYESHADOW_COLORS, eyeshadowMasks, eyeshadowLayers, isEyeshadowLayer, eyeshadowLayerLabel } from "../src/domain/eyeshadow-makeup";
import { FACE_CONTOURS } from "../src/domain/face-landmarks";
import { landmarkPolygon, polygonsOverlap, validatedLandmarkPolygon } from "../src/domain/landmark-polygon";
import { localLayersError } from "../src/domain/mask-validation";
import { browLayers } from "../src/domain/brow-makeup";
import { lipLayers } from "../src/domain/lip-makeup";
describe("automatic upper-eyelid makeup geometry", () => {
  it("creates editable disconnected lids while protecting the eye and brow outlines", () => {
    const face=eyeshadowFace(), masks=eyeshadowMasks(face);
    expect(masks.map(m=>m.points.length)).toEqual([16,16]);
    expect(masks.every(m=>m.feather===0&&!m.inverted)).toBe(true);
    for (const ids of [FACE_CONTOURS.eyeLeft,FACE_CONTOURS.eyeRight,FACE_CONTOURS.browLeft,FACE_CONTOURS.browRight,FACE_CONTOURS.lips]) {
      const protectedMask=landmarkPolygon(face,ids,"protected");
      expect(masks.some(m=>polygonsOverlap(m,protectedMask))).toBe(false);
    }
    expect(polygonsOverlap(masks[0],masks[1])).toBe(false);
    const layers=eyeshadowLayers(face,EYESHADOW_COLORS[0].color,.25);
    expect(localLayersError(layers)).toBe(""); expect(layers.every(isEyeshadowLayer)).toBe(true);
    expect(layers.map(l=>l.id)).toEqual(["auto-eyeshadow-face-1-left","auto-eyeshadow-face-1-right"]);
    expect(eyeshadowLayerLabel(layers[0]!.id)).toBe("人脸 1 · 画面左眼影");
    expect(layers.every(l=>l.params.preserveLuminance)).toBe(true);
    expect([...browLayers(face,"#655044",.3),...lipLayers(face,"#BA405B",.3)].some(isEyeshadowLayer)).toBe(false);
  });
  it.each([false,true])("keeps screen-left naming under rotation and mirroring (%s)",mirror=>{
    const face=eyeshadowFace();
    face.mesh=face.mesh!.map(([x,y])=>{
      const a=mirror?1-x:x;
      return [.5+(a-.5)*Math.cos(.25)-(y-.5)*Math.sin(.25),.5+(a-.5)*Math.sin(.25)+(y-.5)*Math.cos(.25)];
    });
    const masks=eyeshadowMasks(face);
    expect(masks[0].points.reduce((s,p)=>s+p[0],0)).toBeLessThan(masks[1].points.reduce((s,p)=>s+p[0],0));
  });
  it("does not mutate the cached model result",()=>{
    const face=eyeshadowFace(), before=JSON.stringify(face), masks=eyeshadowMasks(face);
    masks[0].points[0]![0]+=.01; expect(JSON.stringify(face)).toBe(before);
  });
  it.each(["missing","small","nonfinite","outside","collapsed","crossed","duplicate"])("rejects %s geometry without fallback",kind=>{
    const face=eyeshadowFace();
    if(kind==="missing") delete face.mesh;
    if(kind==="small") face.mesh=face.mesh!.map(([x,y])=>[.4+(x-.4)*.001,.4+(y-.4)*.001]);
    if(kind==="nonfinite") face.mesh![70]=[NaN,.4];
    if(kind==="outside") face.mesh![300]=[1.1,.4];
    if(kind==="collapsed") face.mesh=Array.from({length:478},()=>[.4,.4]);
    if(kind==="crossed") [face.mesh![161],face.mesh![158]]=[face.mesh![158]!,face.mesh![161]!];
    if(kind==="duplicate") face.mesh![161]=[...face.mesh![246]!];
    expect(()=>eyeshadowMasks(face)).toThrow();
  });
  it("rejects eyelid paint crossing a protected eye",()=>{
    const face=eyeshadowFace();
    for(const id of FACE_CONTOURS.browLeft) face.mesh![id]![1]+=face.height*.2;
    expect(()=>eyeshadowMasks(face)).toThrow(/重叠|交叉/);
  });
  it("rejects invalid persisted face identifiers",()=>{
    for(const id of ["custom","face-0","face-01","face--1"]){
      const face=eyeshadowFace(); face.id=id;
      expect(()=>eyeshadowLayers(face,"#9A7B70",.25)).toThrow("人脸标识");
    }
  });
});
describe("protected polygon overlap",()=>{
  const rectangle=(x:number,y:number,w:number,h:number)=>validatedLandmarkPolygon([[x,y],[x+w,y],[x+w,y+h],[x,y+h]],"test");
  it("detects crossings, contact, and containment in either direction",()=>{
    const a=rectangle(.2,.2,.3,.3), b=rectangle(.25,.25,.1,.1);
    expect(polygonsOverlap(a,b)).toBe(true); expect(polygonsOverlap(b,a)).toBe(true);
    expect(polygonsOverlap(a,rectangle(.5,.25,.1,.1))).toBe(true);
    expect(polygonsOverlap(a,rectangle(.45,.1,.1,.5))).toBe(true);
    expect(polygonsOverlap(a,rectangle(.6,.25,.1,.1))).toBe(false);
  });
});
