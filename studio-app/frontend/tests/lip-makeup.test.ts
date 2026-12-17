import { describe, expect, it } from "vitest";
import { lipLayers, lipMasks, isLipLayer } from "../src/domain/lip-makeup";
import { localLayersError } from "../src/domain/mask-validation";
import { lipFace } from "./lip-makeup.fixture";
const inside = (points:[number,number][], x:number,y:number) => {
  let hit=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++) {
    const a=points[i]!,b=points[j]!;
    if((a[1]>y)!==(b[1]>y) && x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]) hit=!hit;
  }
  return hit;
};
describe("automatic lip contours",()=>{
  it.each([false,true])("separates lips from oral cavity (closed=%s)",closed=>{
    const face=lipFace(0,closed), masks=lipMasks(face);
    expect(masks.map(m=>m.points.length)).toEqual([22,22]);
    expect(masks.every(m=>m.feather===0 && !m.inverted)).toBe(true);
    const cx=face.x+face.width/2,cy=face.y+face.height*.7;
    if(!closed) expect(masks.some(m=>inside(m.points,cx,cy))).toBe(false);
    expect(inside(masks[0].points,cx,cy-face.height*.06)).toBe(true);
    expect(inside(masks[1].points,cx,cy+face.height*.06)).toBe(true);
    expect(masks.some(m=>inside(m.points,cx,cy+face.height*.15))).toBe(false);
    const layers=lipLayers(face,"#ba405b",.35);
    expect(localLayersError(layers)).toBe(""); expect(layers.every(isLipLayer)).toBe(true);
    expect(layers[0]!.params).toEqual({color:"#BA405B",amount:.35,preserveLuminance:true});
  });
  it("retains valid topology on an inclined face",()=>{
    const face=lipFace(); face.mesh=face.mesh!.map(([x,y])=>[.4+(x-.4)*Math.cos(.4)-(y-.4)*Math.sin(.4),.4+(x-.4)*Math.sin(.4)+(y-.4)*Math.cos(.4)]);
    expect(lipMasks(face)).toHaveLength(2);
  });
  it.each(["missing","small","nonfinite","outside","collapsed","crossed"])("rejects %s geometry",kind=>{
    const face=lipFace();
    if(kind==="missing") delete face.mesh;
    if(kind==="small") face.mesh=face.mesh!.map(([x,y])=>[.4+(x-.4)*.001,.4+(y-.4)*.001]);
    if(kind==="nonfinite") face.mesh![13]=[NaN,.4];
    if(kind==="outside") face.mesh![13]=[1.1,.4];
    if(kind==="collapsed") face.mesh=Array.from({length:478},()=>[.4,.4]);
    if(kind==="crossed") [face.mesh![185],face.mesh![409]]=[face.mesh![409]!,face.mesh![185]!];
    expect(()=>lipMasks(face)).toThrow();
  });
});
