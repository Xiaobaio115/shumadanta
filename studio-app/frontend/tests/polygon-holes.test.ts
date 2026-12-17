import { describe, expect, it } from "vitest";
import type { PolygonMask } from "../src/api/types";
import { maskError, maskPointCount } from "../src/domain/mask-validation";
import { movePolygonMask, polygonMaskPath, polygonV2Error, withPolygonContours, type PolygonRing } from "../src/domain/polygon-geometry";
import { clone, defaultRecipe, recipeEqual, recipeHash } from "../src/domain/recipe";
import { normalizeEditableRecipe } from "../src/domain/reshape";

const square = (x: number, y: number, size: number): PolygonRing => [[x,y],[x+size,y],[x+size,y+size],[x,y+size]];
const mask = (): PolygonMask => ({ kind: "POLYGON", version: 2, inverted: false, feather: .02,
  points: square(.1,.1,.8), holes: [square(.2,.2,.15), square(.6,.6,.15)] });
const circle = (x: number, y: number, radius: number, count: number): PolygonRing =>
  Array.from({ length: count }, (_, i) => [x + radius * Math.cos(i * 2 * Math.PI / count), y + radius * Math.sin(i * 2 * Math.PI / count)]);

describe("POLYGON v2 topology", () => {
  it("accepts disjoint holes in either winding and counts all vertices", () => {
    const value = mask(); expect(maskError(value)).toBe(""); expect(maskPointCount(value)).toBe(12);
    expect(maskError({ ...value, points: value.points.slice().reverse(), holes: value.holes?.map(h => h.slice().reverse()) })).toBe("");
    expect(maskError({ ...value, holes: [] })).toBe("");
  });
  it.each([
    ["outside", square(0,0,.15)], ["touch outer edge", square(.1,.2,.15)],
    ["within epsilon", square(.1 + 1e-13,.2,.15)], ["cross outer", square(.8,.2,.15)],
    ["degenerate", [[.2,.2],[.3,.3],[.4,.4]]],
    ["tiny", square(.2,.2,.0001)], ["NaN", [[NaN,.2],[.4,.2],[.4,.4]]],
    ["infinite", [[Infinity,.2],[.4,.2],[.4,.4]]],
    ["repeat", [[.2,.2],[.4,.2],[.4,.2],[.4,.4],[.2,.4]]],
    ["self crossing", [[.2,.2],[.4,.4],[.2,.4],[.4,.2],[.5,.3]]],
    ["backtrack", [[.2,.2],[.4,.2],[.3,.2],[.4,.4],[.2,.4]]],
  ])("rejects %s without repairing away holes", (_name, ring) => {
    const value = { ...mask(), holes: [ring] }, before = structuredClone(value);
    expect(maskError(value)).not.toBe(""); expect(value).toEqual(before);
  });
  it.each([
    ["touching", square(.35,.2,.15)], ["overlapping", square(.3,.2,.15)],
    ["nested", square(.24,.24,.04)], ["duplicate", square(.2,.2,.15)],
  ])("rejects %s holes", (_name, second) => {
    expect(maskError({ ...mask(), holes: [square(.2,.2,.15), second] })).not.toBe("");
  });
  it("rejects a hole cutting through a concave outside even when its vertices are inside", () => {
    const outer: PolygonRing = [[.1,.1],[.9,.1],[.9,.9],[.7,.9],[.7,.4],[.3,.4],[.3,.9],[.1,.9]];
    expect(polygonV2Error(outer, [[[.2,.6],[.8,.6],[.8,.7],[.2,.7]]])).toContain("外轮廓");
  });
  it("uses Euclidean epsilon for adjacent near-zero edges", () => {
    const outer = (x: number, y: number): PolygonRing => [[0,0],[x,y],[.8,0],[.8,.8],[0,.8]];
    expect(polygonV2Error(outer(1e-12,0),[])).toContain("重复顶点");
    expect(polygonV2Error(outer(.6e-12,.6e-12),[])).toContain("重复顶点");
    expect(polygonV2Error(outer(2e-12,2e-12),[])).toBe("");
  });
  it("rejects near-collinear reversal using cross epsilon and negative dot product", () => {
    const backtrack: PolygonRing = [[0,0],[.8,0],[.4,.5e-12],[.8,.8],[0,.8]];
    expect(polygonV2Error(backtrack,[])).toContain("重叠");
    expect(polygonV2Error([[0,0],[.4,0],[.8,.5e-12],[.8,.8],[0,.8]],[])).toBe("");
  });
  it("enforces ring count, per-ring and aggregate point budgets", () => {
    const outer = square(0,0,1);
    const holes = Array.from({length:16}, (_,i) => square(.05 + (i%4)*.22,.05 + Math.floor(i/4)*.22,.1));
    expect(polygonV2Error(outer, holes)).toBe(""); expect(polygonV2Error(outer, [...holes, holes[0]])).toContain("16");
    expect(polygonV2Error(outer, [circle(.5,.5,.2,257)])).toContain("256");
    const dense = [circle(.25,.25,.1,256),circle(.75,.25,.1,256),circle(.75,.75,.1,256),circle(.25,.75,.1,252)];
    expect(polygonV2Error(outer,dense)).toBe(""); dense[3] = circle(.25,.75,.1,253);
    expect(polygonV2Error(outer,dense)).toContain("1024");
  });
  it("keeps exact schema checks and the v1 topology behavior", () => {
    const v1 = { kind: "POLYGON", version: 1, inverted: false, feather: 0,
      points: [[.1,.1],[.9,.8],[.1,.8],[.8,.1],[.9,.2]] };
    expect(maskError(v1)).toBe(""); expect(maskError({ ...v1, version: 2, holes: [] })).not.toBe("");
    expect(maskError({...v1, holes: []})).not.toBe("");
    const { holes, ...withoutHoles } = mask(); expect(maskError(withoutHoles)).not.toBe("");
    expect(maskError({...mask(), extra: true})).not.toBe("");
  });
});

describe("hole-aware editor helpers", () => {
  it("translates every ring by the same clamped vector without mutating input", () => {
    const source = mask(), before = clone(source), moved = movePolygonMask(source,10,-10);
    expect(maskError(moved)).toBe(""); expect(source).toEqual(before);
    const original = [source.points,...source.holes!].flat(), actual = [moved.points,...moved.holes!].flat();
    actual.forEach((p,i) => { expect(p[0]-original[i]![0]).toBeCloseTo(.1); expect(p[1]-original[i]![1]).toBeCloseTo(-.1); });
    expect(moved).toMatchObject({version:2,inverted:false,feather:.02});
  });
  it("preserves v2 when replacing only its outside or normalizing and hashing recipes", async () => {
    const source = mask(), next = withPolygonContours(source,square(0,0,1));
    expect(next.holes).toEqual(source.holes); expect(next.holes).not.toBe(source.holes);
    expect(withPolygonContours({...source,version:2,holes:[]},source.points).version).toBe(2);
    const recipe = defaultRecipe(); recipe.localAdjustments.push({ id:"hole",version:1,kind:"LOCAL_EXPOSURE",enabled:true,exposureEv:1,mask:next });
    const before = clone(recipe); normalizeEditableRecipe(recipe); expect(recipeEqual(recipe,before)).toBe(true);
    const changed = clone(recipe); const changedMask = changed.localAdjustments[0]!.mask;
    if (changedMask.kind === "POLYGON" && changedMask.version === 2) changedMask.holes[0]![0]![0] += .01;
    expect(await recipeHash(changed)).not.toBe(await recipeHash(recipe));
  });
  it("builds one even-odd compound path and complements the whole mask on inversion", () => {
    const source = mask(), normal = polygonMaskPath(source), inverted = polygonMaskPath({...source,inverted:true});
    expect(normal.match(/M/g)).toHaveLength(3); expect(normal.match(/Z/g)).toHaveLength(3);
    expect(normal).toContain("M200,200"); expect(inverted).toBe("M0,0H1000V1000H0Z" + normal);
    expect(polygonMaskPath({...source,feather:.05})).toBe(normal);
  });
});
