import { describe, expect, it } from "vitest";
import { browLayers, browMasks, isBrowLayer, browLayerLabel } from "../src/domain/brow-makeup";
import { lipLayers } from "../src/domain/lip-makeup";
import { localLayersError } from "../src/domain/mask-validation";
import { FACE_CONTOURS } from "../src/domain/face-landmarks";
import { browFace } from "./brow-makeup.fixture";
const inside=(points:[number,number][],x:number,y:number)=>{
  let hit=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[i]!,b=points[j]!;
    if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]) hit=!hit;
  }
  return hit;
};
describe("automatic brow contours",()=>{
  it("creates two disconnected outlines, leaving eyes, nose and mouth outside",()=>{
    const face=browFace(), masks=browMasks(face), cx=face.x+face.width/2;
    expect(masks.map(m=>m.points.length)).toEqual([10,10]);
    expect(masks.every(m=>m.feather===0&&!m.inverted)).toBe(true);
    for(const offset of [-.24,.24]){
      expect(masks.some(m=>inside(m.points,cx+face.width*offset,face.y+face.height*.235))).toBe(true);
      expect(masks.some(m=>inside(m.points,cx+face.width*offset,face.y+face.height*.42))).toBe(false);
    }
    expect(masks.some(m=>inside(m.points,cx,face.y+face.height*.3))).toBe(false);
    expect(masks.some(m=>inside(m.points,cx,face.y+face.height*.7))).toBe(false);
    const layers=browLayers(face,"#655044",.3);
    expect(localLayersError(layers)).toBe(""); expect(layers.every(isBrowLayer)).toBe(true);
    expect(layers.map(l=>l.id)).toEqual(["auto-brow-face-1-left","auto-brow-face-1-right"]);
    expect(browLayerLabel(layers[0]!.id)).toBe("人脸 1 · 画面左眉");
    expect(lipLayers(face,"#ba405b",.3).some(isBrowLayer)).toBe(false);
    expect(layers[0]!.params.preserveLuminance).toBe(true);
  });
  it.each([false,true])("keeps screen-left naming for mirrored/inclined coordinates (mirror=%s)",mirror=>{
    const face=browFace();
    face.mesh=face.mesh!.map(([x,y])=>{
      const a=mirror?1-x:x;
      return [.5+(a-.5)*Math.cos(.25)-(y-.5)*Math.sin(.25),.5+(a-.5)*Math.sin(.25)+(y-.5)*Math.cos(.25)];
    });
    const masks=browMasks(face);
    expect(masks[0].points.reduce((s,p)=>s+p[0],0)).toBeLessThan(masks[1].points.reduce((s,p)=>s+p[0],0));
  });
  it("copies geometry rather than mutating the model result",()=>{
    const face=browFace(), original=JSON.stringify(face); const masks=browMasks(face);
    masks[0].points[0]![0]+=.02; expect(JSON.stringify(face)).toBe(original);
  });
  it.each(["missing","small","nonfinite","outside","collapsed","crossed","duplicate"])("rejects %s geometry",kind=>{
    const face=browFace();
    if(kind==="missing") delete face.mesh;
    if(kind==="small") face.mesh=face.mesh!.map(([x,y])=>[.4+(x-.4)*.001,.4+(y-.4)*.001]);
    if(kind==="nonfinite") face.mesh![70]=[NaN,.4];
    if(kind==="outside") face.mesh![300]=[1.1,.4];
    if(kind==="collapsed") face.mesh=Array.from({length:478},()=>[.4,.4]);
    if(kind==="crossed") [face.mesh![63],face.mesh![66]]=[face.mesh![66]!,face.mesh![63]!];
    if(kind==="duplicate") face.mesh![63]=[...face.mesh![70]!];
    expect(()=>browMasks(face)).toThrow();
  });
  it("rejects unrecognized face identifiers before creating a persistable layer",()=>{
    const face=browFace(); face.id="custom"; expect(()=>browLayers(face,"#655044",.3)).toThrow("人脸标识");
  });
});
