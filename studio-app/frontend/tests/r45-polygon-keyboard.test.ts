import { describe, expect, it } from "vitest";
import type { PolygonMask } from "../src/api/types";
import { nudgePolygonKeyboard, polygonKeyboardStep, samePolygonContours, type PolygonKeyboardTarget } from "../src/domain/polygon-keyboard";
import { maskError } from "../src/domain/mask-validation";
import { polygonV2Error, type PolygonRing } from "../src/domain/polygon-geometry";

const square = (a: number, b: number): PolygonRing => [[a,a],[b,a],[b,b],[a,b]];
const mask = (version: 1 | 2 = 2): PolygonMask => version === 1
  ? { kind: "POLYGON", version, inverted: true, feather: .04, points: square(.1,.9) }
  : { kind: "POLYGON", version, inverted: true, feather: .04, points: square(.1,.9), holes: [square(.2,.3), square(.6,.7)] };
const baseKey = { key: "ArrowRight", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, defaultPrevented: false };
const rings = (value: PolygonMask) => [value.points, ...(value.version === 2 ? value.holes : [])];
function updated(source: PolygonMask, target: PolygonKeyboardTarget, x: number, y: number, width = 600, height = 400) {
  const result = nudgePolygonKeyboard(source, target, { x, y }, { width, height });
  expect(result.kind).toBe("updated");
  if (result.kind !== "updated") throw new Error(result.message);
  expect(maskError(result.mask)).toBe("");
  return result;
}

describe("R45 polygon keyboard geometry", () => {
  it.each([['ArrowLeft',-1,0],['ArrowRight',1,0],['ArrowUp',0,-1],['ArrowDown',0,1]] as const)("maps %s to 1 or 10 CSS pixels", (key,x,y) => {
    expect(polygonKeyboardStep({ ...baseKey, key })).toEqual({ x, y });
    expect(polygonKeyboardStep({ ...baseKey, key, shiftKey: true })).toEqual({ x: x*10, y: y*10 });
  });
  it.each(["altKey", "ctrlKey", "metaKey", "isComposing", "defaultPrevented"] as const)("leaves %s to its owner", flag => {
    expect(polygonKeyboardStep({ ...baseKey, [flag]: true })).toBeNull();
  });
  it.each(["Enter", "Escape", "Tab", " ", "Home", "z"])("does not claim %s", key => {
    expect(polygonKeyboardStep({ ...baseKey, key })).toBeNull();
  });
  it.each([[600,400], [300,800], [1200,800]])("uses the current displayed %sx%s frame on each axis", (width,height) => {
    const source = mask();
    for (const [x,y] of [[1,0],[0,-1],[10,0],[0,10]]) {
      const next = updated(source, { kind:"vertex", index:0 }, x!,y!,width,height).mask;
      expect((next.points[0]![0] - source.points[0]![0])*width).toBeCloseTo(x!);
      expect((next.points[0]![1] - source.points[0]![1])*height).toBeCloseTo(y!);
      expect(next.points.slice(1)).toEqual(source.points.slice(1));
      expect(next.version === 2 && next.holes).toEqual(source.version === 2 && source.holes);
    }
    expect(source).toEqual(mask());
  });
  it.each([1,2] as const)("retains v%s, feather, inversion and independent point arrays", version => {
    const source = mask(version), before = structuredClone(source);
    const next = updated(source, { kind:"vertex", index:0 }, -1,0).mask;
    expect(next).toMatchObject({ version, inverted:true, feather:.04 });
    next.points[1]![0] = .5;
    if (next.version === 2) next.holes[0]![0]![0] = .4;
    expect(source).toEqual(before);
  });
  it("changes one inner vertex while preserving the outer and other hole", () => {
    const source = mask(), next = updated(source, { kind:"vertex", index:0, hole:1 }, -10,0).mask;
    expect(next.points).toEqual(source.points);
    if (next.version !== 2 || source.version !== 2) throw new Error("v2 expected");
    expect(next.holes[0]).toEqual(source.holes[0]);
    expect(next.holes[1]!.slice(1)).toEqual(source.holes[1]!.slice(1));
    expect(next.holes[1]![0]![0]).toBeCloseTo(.6-10/600);
  });
  it.each([[-1000,0,-.1,0],[1000,0,.1,0],[0,-1000,0,-.1],[0,1000,0,.1]])("clamps all rings together for (%s,%s)", (x,y,dx,dy) => {
    const source = mask(), result = updated(source, {kind:"move"}, x,y);
    expect(result.clamped).toBe(true);
    rings(result.mask).forEach((ring,r) => ring.forEach((point,i) => {
      expect(point[0] - rings(source)[r]![i]![0]).toBeCloseTo(dx);
      expect(point[1] - rings(source)[r]![i]![1]).toBeCloseTo(dy);
    }));
    const blocked = nudgePolygonKeyboard(result.mask, {kind:"move"}, {x,y}, {width:600,height:400});
    expect(blocked.kind).toBe("unchanged");
    expect(source).toEqual(mask());
  });
  it("preserves legacy v1 topology during a whole move", () => {
    const source: PolygonMask = { ...mask(1), points:[[.1,.1],[.8,.8],[.1,.8],[.6,.1]] };
    expect(maskError(source)).toBe(""); expect(polygonV2Error(source.points,[])).not.toBe("");
    expect(updated(source,{kind:"move"},1,0).mask.version).toBe(1);
  });
  const invalidCases: [string, PolygonMask, PolygonKeyboardTarget, number, number][] = [
    ["outer out of bounds", mask(1), {kind:"vertex",index:0}, -100,0],
    ["v1 self intersection", {...mask(1),points:[[.1,.1],[.2,.1],[.2,.2],[.1,.2]]}, {kind:"vertex",index:0}, 120,30],
    ["v1 duplicate vertex", mask(1), {kind:"vertex",index:0}, 480,0],
    ["collapsed area", {...mask(1),points:[[.1,.1],[.9,.1],[.5,.11]]}, {kind:"vertex",index:2}, 0,-4],
    ["outer touching a hole", mask(), {kind:"vertex",index:0}, 120,0],
    ["hole reaching outer", mask(), {kind:"vertex",index:0,hole:0}, -60,0],
    ["holes intersecting", mask(), {kind:"vertex",index:2,hole:0}, 240,160],
  ];
  it.each(invalidCases)("rejects %s without mutating any contour", (_name,source,target,x,y) => {
    const before = structuredClone(source);
    const result = nudgePolygonKeyboard(source,target,{x,y},{width:600,height:400});
    expect(result.kind).toBe("rejected");
    if (result.kind === "rejected") expect(result.message).toContain("未提交");
    expect(source).toEqual(before);
  });
  it.each([[0,400], [600,0], [NaN,400], [600,Infinity], [-1,400]])("rejects unavailable frame %s x %s", (width,height) => {
    expect(nudgePolygonKeyboard(mask(), {kind:"move"}, {x:1,y:0}, {width,height}).kind).toBe("rejected");
  });
  it.each([{index:-1}, {index:256}, {index:0,hole:2}, {index:0,hole:-2}, {index:.5}])("rejects a stale vertex %j", target => {
    expect(nudgePolygonKeyboard(mask(), {kind:"vertex",...target}, {x:1,y:0}, {width:600,height:400}).kind).toBe("rejected");
  });
  it("detects no-ops across every ring, including empty-hole v2", () => {
    const source = mask(), next = structuredClone(source);
    expect(samePolygonContours(source,next)).toBe(true);
    if (next.version === 2) next.holes[1]![1]![0] += .001;
    expect(samePolygonContours(source,next)).toBe(false);
    expect(nudgePolygonKeyboard(source,{kind:"move"},{x:0,y:0},{width:600,height:400}).kind).toBe("unchanged");
    const empty: PolygonMask = { ...mask(1), version:2, holes:[] };
    expect(updated(empty,{kind:"move"},1,0).mask).toMatchObject({version:2,holes:[]});
  });
});
