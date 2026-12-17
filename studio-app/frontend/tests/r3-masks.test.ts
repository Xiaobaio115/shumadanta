import { describe, it, expect } from "vitest";
import { brushWeights, strokeCoverage, imagePoint, moveBrush } from "../src/domain/brush";
import { maskError, localLayersError, backgroundError, normalizeBackground, strokeCapacityError } from "../src/domain/mask-validation";
import { zeroColor, defaultRecipe, clone } from "../src/domain/recipe";
import type { BrushMask, BrushStroke, LocalColor } from "../src/api/types";
const stroke = (patch: Partial<BrushStroke> = {}): BrushStroke => ({ mode: "ADD", radius: .2, hardness: 1, opacity: .5, points: [[.5,.5]], ...patch });
const mask = (strokes: BrushStroke[] = []): BrushMask => ({ kind: "BRUSH", version: 1, inverted: false, strokes });
const layer = (id = "m", strokes: BrushStroke[] = []): LocalColor => ({ id, kind: "LOCAL_COLOR", version: 1, enabled: true, params: zeroColor(), mask: mask(strokes) });
const points = (n: number): [number, number][] => Array.from({ length: n }, () => [.5,.5]);
describe("R3 strict validation", () => {
  it("accepts old exposure and all seven local color parameters without changing legacy masks", () => {
    const old = { id: "old", kind: "LOCAL_EXPOSURE", version: 1, enabled: false, exposureEv: .5, mask: { kind: "RADIAL", x1: .2, y1: .2, x2: .8, y2: .8, feather: .3, inverted: false } };
    expect(localLayersError([old, layer()])).toBe("");
    expect(maskError({ ...old.mask, extra: true })).not.toBe("");
  });
  it.each([null, {}, { ...mask(), version: true }, { ...mask(), extra: 1 }, { ...mask(), inverted: 1 }, { ...mask(), strokes: {} }])("rejects malformed mask %j", value => expect(maskError(value)).not.toBe(""));
  it.each([{ radius: true }, { radius: .0019 }, { radius: .5001 }, { hardness: NaN }, { opacity: Infinity }, { opacity: -1 }, { mode: "add" }, { points: [] }, { points: [[1,2]] }, { points: [[0,0,0]] }, { points: [[false,0]] }, { extra: 1 }])("rejects invalid stroke %j", patch => expect(maskError(mask([{ ...stroke(), ...patch } as BrushStroke]))).not.toBe(""));
  it("requires every field and all color parameters, including disabled layers", () => {
    const l = layer(); l.enabled = false;
    delete (l.params as any).tint; expect(localLayersError([l])).not.toBe("");
    const other = layer(); (other.params as any).contrast = true; expect(localLayersError([other])).not.toBe("");
    expect(localLayersError([{ ...layer(), ignored: 1 }])).not.toBe("");
    expect(localLayersError([{ ...layer(), version: 1.1 }])).not.toBe("");
    const missing = layer(); delete (missing as any).enabled; expect(localLayersError([missing])).not.toBe("");
  });
  it("counts Unicode code points, rejects duplicate and Unicode whitespace IDs", () => {
    expect(localLayersError([layer("😀".repeat(100))])).toBe("");
    expect(localLayersError([layer("😀".repeat(101))])).not.toBe("");
    for (const id of ["", " \t\n", "\u0085", "\u001c", "\u00a0\u3000"]) expect(localLayersError([layer(id)])).not.toBe("");
    expect(localLayersError([layer(), layer()])).not.toBe("");
  });
  it("enforces inclusive stroke, point, mask, layer and recipe budgets including disabled", () => {
    expect(maskError(mask(Array.from({ length: 64 }, () => stroke())))).toBe("");
    expect(maskError(mask(Array.from({ length: 65 }, () => stroke())))).toContain("64");
    expect(maskError(mask([stroke({ points: points(256) })]))).toBe("");
    expect(maskError(mask([stroke({ points: points(257) })]))).toContain("256");
    const full = Array.from({ length: 8 }, () => stroke({ points: points(256) }));
    expect(maskError(mask(full))).toBe("");
    expect(maskError(mask([...full, stroke()]))).toContain("2048");
    const layers = Array.from({ length: 4 }, (_, i) => ({ ...layer(String(i), full), enabled: false }));
    expect(localLayersError(layers)).toBe("");
    expect(localLayersError([...layers, layer("overflow", [stroke()])])).toContain("8192");
    expect(localLayersError(Array.from({ length: 8 }, (_, i) => layer(String(i))))).toBe("");
    expect(localLayersError(Array.from({ length: 9 }, (_, i) => layer(String(i))))).toContain("8");
    expect(strokeCapacityError(mask(), layers, 1)).toContain("8192");
    expect(strokeCapacityError(mask(full), [], 1)).toContain("2048");
    expect(strokeCapacityError(mask(), [], 257)).toContain("整笔已取消");
  });
  it("distinguishes omitted background from empty object; normalizes solid color; accepts disabled references", () => {
    const l = { ...layer(), enabled: false };
    expect(backgroundError(undefined, [l])).toBe("");
    expect(backgroundError({}, [l])).not.toBe("");
    const r = defaultRecipe(); delete (r as any).background; normalizeBackground(r); expect(r.background.mode).toBe("KEEP");
    r.localAdjustments = [l]; r.background = { mode: "SOLID", foregroundMaskId: l.id, backgroundBlobId: null, color: "#a1b2c3" };
    expect(backgroundError(r.background, [l])).toBe(""); normalizeBackground(r); expect(r.background.color).toBe("#A1B2C3");
    expect(backgroundError({ ...r.background, color: "#abc" }, [l])).not.toBe("");
    expect(backgroundError({ ...r.background, foregroundMaskId: "missing" }, [l])).not.toBe("");
    expect(backgroundError({ mode: "TRANSPARENT", foregroundMaskId: l.id, backgroundBlobId: null }, [l])).toBe("");
    expect(backgroundError({ mode: "KEEP", foregroundMaskId: l.id, backgroundBlobId: null }, [l])).not.toBe("");
  });
});
describe("R3 source-space brush coverage", () => {
  it("uses Euclidean circles on non-square source images", () => {
    const s = stroke({ radius: .25, opacity: 1 }); const w = strokeCoverage(s, 201, 101, 2);
    const at = (x: number, y: number) => w[y * 201 + x];
    expect(at(100,50)).toBe(1); expect(at(124,50)).toBe(1); expect(at(100,74)).toBe(1);
    expect(at(126,50)).toBe(0); expect(at(100,76)).toBe(0);
  });
  it("soft edge matches analytic hardness curve at pixel centers", () => {
    const w = strokeCoverage(stroke({ radius: .4, hardness: .5 }), 101,101);
    const expected = Math.max(0, Math.min(1, (1 - (30/101)/.4)/.5));
    expect(w[50*101+80]).toBeCloseTo(expected, 6);
  });
  it("single stroke self-intersection and repeated points never accumulate opacity", () => {
    const s = stroke({ points: [[.2,.5],[.8,.5],[.5,.2],[.5,.8],[.5,.8]] });
    const w = brushWeights(mask([s]),101,101);
    expect(w[50*101+50]).toBe(.5); expect(Array.from(w).every(Number.isFinite)).toBe(true);
    expect(Math.max(...w)).toBe(.5);
  });
  it("ADD and ERASE compose in order; inversion is applied once", () => {
    const add = stroke(), erase = stroke({ mode: "ERASE" });
    expect(brushWeights(mask([add,add,erase]),1,1)[0]).toBe(.375);
    expect(brushWeights(mask([erase,add,add]),1,1)[0]).toBe(.75);
    expect(brushWeights({ ...mask([add,add,erase]), inverted: true },1,1)[0]).toBe(.625);
    expect(brushWeights(mask([erase]),1,1)[0]).toBe(0);
    expect(brushWeights({ ...mask(), inverted: true },1,1)[0]).toBe(1);
  });
  it("common displacement clamps every stroke while preserving radius/hardness/opacity", () => {
    const m = mask([stroke({ points: [[.2,.3],[.8,.7]] }), stroke({ mode: "ERASE", radius: .05, hardness: .2, points: [[.4,.5]] })]);
    const original = clone(m); const moved = moveBrush(m, { x: 0,y: 0 }, { x: 2,y: -2 });
    expect(moved.strokes[0]!.points[0]![0]).toBeCloseTo(.4); expect(moved.strokes[0]!.points[0]![1]).toBe(0);
    expect(moved.strokes[0]!.points[1]![0]).toBe(1); expect(moved.strokes[1]!.points[0]![1]).toBeCloseTo(.2);
    expect(moved.strokes[1]).toMatchObject({ mode: "ERASE", radius: .05, hardness: .2, opacity: .5 }); expect(m).toEqual(original);
  });
  it("maps the same source coordinate after zoom/pan and clamps only when requested", () => {
    expect(imagePoint(35,70,{ left: 10,top: 20,width: 100,height: 200 })).toEqual({ x: .25,y: .25 });
    expect(imagePoint(400,350,{ left: 300,top: 150,width: 400,height: 800 })).toEqual({ x: .25,y: .25 });
    expect(imagePoint(-1,200,{ left: 0,top: 0,width: 100,height: 100 })).toEqual({ x: 0,y: 1 });
    expect(imagePoint(-1,200,{ left: 0,top: 0,width: 100,height: 100 },false)).toEqual({ x: -.01,y: 2 });
  });
});
