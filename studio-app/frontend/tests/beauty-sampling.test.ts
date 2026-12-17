import { describe, expect, it } from "vitest";
import { representativeCheek, overlappingBeautyFaces, CHEEK_REGIONS, type BeautyRaster } from "../src/domain/beauty-sampling";
import type { FaceCandidate } from "../src/api/types";
const makeFace = (): FaceCandidate => {
  const mesh: [number,number][] = Array.from({length:478}, () => [.5,.5]);
  [[.30,.55],[.22,.50],[.38,.50],[.22,.62],[.38,.62]].forEach((p,i) => {mesh[CHEEK_REGIONS[0][i]!] = p as [number,number];});
  mesh[425] = [.72,.55];
  return {id:"face-1",x:.1,y:.1,width:.8,height:.8,confidence:.99,landmarks:[[.3,.3],[.7,.3],[.6,.4],[.4,.7],[.6,.7]],mesh};
};
function raster(face: FaceCandidate, colors: number[][]): BeautyRaster {
  const width=200, height=200, data=new Uint8ClampedArray(width*height*4);
  colors.forEach((rgb,index) => {
    const [x,y]=face.mesh![CHEEK_REGIONS[0][index]!]!;
    for(let py=Math.floor(y*height)-3;py<=Math.floor(y*height)+3;py++)
      for(let px=Math.floor(x*width)-3;px<=Math.floor(x*width)+3;px++) data.set([...rgb,255],(py*width+px)*4);
  }); return {width,height,data};
}
const skin=[170,110,80], light=[245,225,215], shadow=[25,20,20];
describe("representative cheek sampling", () => {
  it("chooses a real majority patch when the old cheek point is a highlight", () => {
    const f=makeFace(), a=raster(f,[light,skin,skin,skin,shadow]);
    const value=representativeCheek(f,a,200,200);
    expect(value).toEqual({sample:{x:.22,y:.50},method:"consensus"});
    expect(CHEEK_REGIONS[0].map(i=>f.mesh![i])).toContainEqual([value.sample.x,value.sample.y]);
  });
  it.each([[68,42,30],[220,165,126],[148,85,105],[120,120,120]])("does not use a fixed skin-color threshold (%s)", (r,g,b) => {
    const f=makeFace(), a=raster(f,[light,[r,g,b],[r,g,b],[r,g,b],shadow]);
    expect(representativeCheek(f,a,200,200)).toEqual({sample:{x:.22,y:.50},method:"consensus"});
  });
  it("keeps the existing point when all valid colors tie", () => {
    const f=makeFace();expect(representativeCheek(f,raster(f,Array(5).fill(skin)),200,200)).toEqual({sample:{x:.3,y:.55},method:"consensus"});
  });
  it("excludes near-black and white clipping without treating their RGB as skin", () => {
    const f=makeFace();expect(representativeCheek(f,raster(f,[[255,255,255],skin,skin,skin,[0,0,0]]),200,200).sample).toEqual({x:.22,y:.5});
  });
  it("retains geometry when fewer than three valid patches remain", () => {
    const f=makeFace();expect(representativeCheek(f,raster(f,[light,skin]),200,200)).toEqual({sample:{x:.3,y:.55},method:"geometry"});
  });
  it("never allows hidden transparent RGB to select a location", () => {
    const f=makeFace(), a=raster(f,Array(5).fill(skin));for(let i=3;i<a.data.length;i+=4)a.data[i]=0;
    expect(representativeCheek(f,a,200,200).method).toBe("geometry");
  });
  it("ignores out-of-face, duplicate and malformed landmark candidates", () => {
    const f=makeFace(),a=raster(f,Array(5).fill(skin));f.mesh![50]=[NaN,.5];f.mesh![101]=[.99,.5];f.mesh![123]=[.3,.55];f.mesh![187]=[.3,.55];
    expect(representativeCheek(f,a,200,200).method).toBe("geometry");
  });
  it("never blends left and right cheek coordinates", () => {
    const f=makeFace(),a=raster(f,[light,skin,skin,skin,shadow]);f.mesh![425]=[.7,.55];
    expect(representativeCheek(f,a,200,200).sample.x).toBeLessThan(.4);
  });
  it("uses the mirrored visible cheek symmetrically", () => {
    const f=makeFace(),a=raster(f,[light,skin,skin,skin,shadow]), mirrored=structuredClone(f);
    for(let i=0;i<5;i++)mirrored.mesh![CHEEK_REGIONS[1][i]!]=[1-f.mesh![CHEEK_REGIONS[0][i]!]![0],f.mesh![CHEEK_REGIONS[0][i]!]![1]];
    mirrored.mesh![205]=[.28,.55];mirrored.landmarks[2]=[.4,.4];
    const pixels=new Uint8ClampedArray(a.data.length);
    for(let y=0;y<200;y++)for(let x=0;x<200;x++)pixels.set(a.data.subarray((y*200+x)*4,(y*200+x)*4+4),(y*200+199-x)*4);
    expect(representativeCheek(mirrored,{...a,data:pixels},200,200)).toEqual({sample:{x:.78,y:.5},method:"consensus"});
  });
  it("falls back for missing, wrongly framed or malformed preview pixels", () => {
    const f=makeFace(), a=raster(f,Array(5).fill(skin));
    for(const value of [null,{...a,width:100},{...a,data:new Uint8ClampedArray(4)}])expect(representativeCheek(f,value,200,200).method).toBe("geometry");
    expect(representativeCheek(f,a,400,200).method).toBe("geometry");
    expect(representativeCheek(f,a,NaN,200).method).toBe("geometry");
  });
  it("preserves the face and raster inputs", () => {
    const f=makeFace(),a=raster(f,[light,skin,skin,skin,shadow]),before=structuredClone({f,a});
    representativeCheek(f,a,200,200);expect({f,a}).toEqual(before);
  });
});

describe("overlapping beauty faces", () => {
  const simple=(id:string,x:number,y:number,w=.2,h=.2):FaceCandidate=>({id,x,y,width:w,height:h,confidence:.99,landmarks:[]});
  it("marks only intersecting pairs, independent of their order",()=>{
    const faces=[simple("a",.1,.1),simple("b",.25,.25),simple("c",.7,.7)];
    expect([...overlappingBeautyFaces(faces)].sort()).toEqual(["a","b"]);
    expect([...overlappingBeautyFaces(faces.reverse())].sort()).toEqual(["a","b"]);
  });
  it("does not flag touching edges or separated bounds",()=>{
    expect(overlappingBeautyFaces([simple("a",0,0,.25,.25),simple("b",.25,0)])).toEqual(new Set());
  });
  it("uses actual mesh bounds even when detector boxes overlap",()=>{
    const a=simple("a",.1,.1,.8,.8),b=simple("b",.1,.1,.8,.8);
    a.mesh=Array.from({length:478},(_,i)=>[.1+i%2*.1,.1+Math.floor(i/2)%2*.1]);
    b.mesh=Array.from({length:478},(_,i)=>[.6+i%2*.1,.6+Math.floor(i/2)%2*.1]);
    expect(overlappingBeautyFaces([a,b])).toEqual(new Set());
  });
});

// An intersecting face can put the original patch across a rim. Verify that a
// safe lower-cheek pair is required, even when the upper medoid is mixed.
describe("overlap sampling at a bright rim", () => {
  function fixture() {
    const face = makeFace();
    const pixels = raster(face, Array(5).fill([120,120,120]));
    const patch = (point: number[], value: (x: number) => number[]) => {
      const [cx, cy] = point.map(v => Math.floor(v * pixels.width));
      for (let y=cy!-1; y<=cy!+1; y++) for (let x=cx!-1; x<=cx!+1; x++)
        pixels.data.set([...value(x), 255], (y*pixels.width+x)*4);
    };
    for (const id of CHEEK_REGIONS[0])
      patch(face.mesh![id]!, x => Array(3).fill(x%2 ? 180 : 60));
    face.mesh![216] = [.28,.65]; face.mesh![212] = [.32,.70]; face.mesh![202] = [.34,.72];
    patch(face.mesh![216]!, () => [105,82,75]);
    return {face, pixels, patch};
  }
  it("keeps a non-overlapping face and a lone supported lower patch at their original sample", () => {
    const {face, pixels, patch} = fixture();
    const original = representativeCheek(face,pixels,200,200);
    expect(representativeCheek(face,pixels,200,200,true)).toEqual(original);
    patch(face.mesh![212]!, () => [20,45,210]);
    expect(representativeCheek(face,pixels,200,200,true)).toEqual(original);
    patch(face.mesh![212]!, () => [106,83,77]);
    expect(representativeCheek(face,pixels,200,200,false)).toEqual(original);
    expect(representativeCheek(face,pixels,200,200,true).sample).toEqual({x:.28,y:.65});
  });
});
