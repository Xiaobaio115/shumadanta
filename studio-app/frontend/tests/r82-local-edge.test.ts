import { expect, it } from "vitest";
import type { PolygonMask } from "../src/api/types";
import { fitLocalEdge } from "../src/domain/local-edge";
import { buildEdgeMap } from "../src/domain/smart-selection";

function scene(width = 160, height = 128, pixel: (x: number, y: number) => number = (x, _y) => x >= 43 ? 200 : 10) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const v = pixel(x, y); rgba.set([v, v, v, 255], (y * width + x) * 4);
  }
  const mask: Extract<PolygonMask, {version: 2}> = { kind: "POLYGON", version: 2, inverted: true, feather: .01,
    points: [[40,64],[40,84],[40,104],[120,104],[120,24],[40,24],[40,44]].map(([x,y]) => [x/width,y/height]),
    holes: [[[.45,.45],[.5,.45],[.5,.5],[.45,.5]]] };
  return { map: buildEdgeMap(rgba,width,height), mask };
}

it("moves the center and two neighbours across the closing seam without mutating the layer", () => {
  const { map,mask } = scene(), original = structuredClone(mask);
  const fit = fitLocalEdge(map,mask,0);
  if (!("points" in fit)) throw Error(fit.message);
  expect(fit.changed).toBe(3);
  for (const i of [6,0,1]) expect(fit.points[i]).toEqual([43/160,mask.points[i][1]]);
  expect(fit.points.slice(2,6)).toEqual(mask.points.slice(2,6));expect(mask).toEqual(original);
  expect(fitLocalEdge(map,{...mask,points:fit.points},0)).toHaveProperty("message");
});
it.each([false,true])("follows a circular edge on a wide preview, reversed=%s", reverse => {
  const {map,mask} = scene(400,160,(x,y)=> Math.hypot(x+.5-200,y+.5-80) <= 53 ? 0 : 255);
  mask.holes = [];
  mask.points = Array.from({length:20},(_,i)=>[.5+50*Math.cos(i*Math.PI/10)/400,.5+50*Math.sin(i*Math.PI/10)/160]);
  if (reverse) mask.points.reverse();
  const fit = fitLocalEdge(map,mask,0);
  if (!("points" in fit)) throw Error(fit.message);
  expect(fit.changed).toBe(3);
  for (const i of [0,1,19]) {
    const [x,y] = fit.points[i];expect(Math.abs(Math.hypot(x*400-200,y*160-80)-53)).toBeLessThan(1);
  }
});
it.each([
  ["flat",()=>25], ["weak",(x:number)=>x>=43?111:102], ["two edges",(x:number)=>x>=37&&x<43?255:0],
  ["isolated glint",(x:number,y:number)=>x>=43&&y===64?255:0], ["out of range",(x:number)=>x>=48?255:0],
] as const)("leaves %s unchanged",(_,pixel)=>{
  const {map,mask}=scene(160,128,pixel);expect(fitLocalEdge(map,mask,0)).toHaveProperty("message");
});
it("rejects a local edit that crosses a hole",()=>{
  const {map,mask}=scene();mask.holes=[[[41/160,.45],[42/160,.45],[42/160,.55],[41/160,.55]]];
  expect(fitLocalEdge(map,mask,0)).toEqual({message:expect.stringContaining("孔洞")});
});
it("protects sharp corners, invalid targets and missing pixels",()=>{
  const {map,mask}=scene();
  for (const i of [-1,2,NaN,1.3,7]) expect(fitLocalEdge(map,mask,i)).toHaveProperty("message");
  expect(fitLocalEdge({...map,luminance:undefined},mask,0)).toHaveProperty("message");
});
it("supports the original polygon format",()=>{
  const {map,mask}=scene();const {holes,...base}=mask;
  expect(fitLocalEdge(map,{...base,version:1},0)).toHaveProperty("changed",3);
});
