import { describe, expect, it } from "vitest";
import { localLayersError } from "../src/domain/mask-validation";
import { clampRepairSource, isRepairLayer, newRepairLayer, repairCenter, repairHasSource, repairSource, repairSourceWasClamped, withRepairRange, withRepairSource } from "../src/domain/easy-repair";
import { createLocal } from "../src/domain/creative";

describe("R34 point repair source geometry", () => {
  it("starts with a tiny valid identity operation instead of covering half the image", () => {
    const layer = newRepairLayer("point-1");
    expect(layer.mask.x2 - layer.mask.x1).toBeCloseTo(.04);
    expect(layer.mask.y2 - layer.mask.y1).toBeCloseTo(.04);
    expect(repairHasSource(layer)).toBe(false);
    expect(layer.params.method).toBe("BOUNDARY_V2");
    expect(repairSource(layer)).toEqual(repairCenter(layer.mask));
    expect(localLayersError([layer])).toBe("");
  });
  it("converts an absolute source to center-relative offsets without mutating the layer", () => {
    const layer = newRepairLayer("one"), before = JSON.stringify(layer);
    const next = withRepairSource(layer, { x: .8, y: .2 })!;
    expect(next.params.sourceOffsetX).toBeCloseTo(.3);
    expect(next.params.sourceOffsetY).toBeCloseTo(-.3);
    expect(repairSource(next)).toEqual({ x: .8, y: .2 });
    expect(JSON.stringify(layer)).toBe(before);
    expect(localLayersError([next])).toBe("");
  });
  it("clamps the whole source footprint and rejects nonfinite points", () => {
    const layer = newRepairLayer("one");
    const next = withRepairSource(layer, { x: -100, y: 100 })!;
    expect(repairSource(next).x).toBeCloseTo(.02);
    expect(repairSource(next).y).toBeCloseTo(.98);
    expect(withRepairSource(layer, { x: NaN, y: .5 })).toBeNull();
    expect(clampRepairSource(layer.mask, { x: .5, y: Infinity })).toBeNull();
  });
  it("moving and resizing a sampled target keeps the same absolute clean texture", () => {
    const layer = withRepairSource(newRepairLayer("one"), { x: .7, y: .3 })!;
    const next = withRepairRange(layer, { ...layer.mask, x1: .2, x2: .3, y1: .3, y2: .4 })!;
    expect(repairSource(next).x).toBeCloseTo(.7);
    expect(repairSource(next).y).toBeCloseTo(.3);
    expect(next.params.sourceOffsetX).toBeCloseTo(.45);
    expect(next.params.sourceOffsetY).toBeCloseTo(-.05);
    expect(next.mask).not.toBe(layer.mask);
  });
  it("keeps an unsampled target harmless when drawn or moved", () => {
    const layer = newRepairLayer("one");
    const next = withRepairRange(layer, { ...layer.mask, x1: .1, x2: .2, y1: .3, y2: .4 })!;
    expect(next.params.sourceOffsetX).toBe(0);
    expect(next.params.sourceOffsetY).toBe(0);
  });
  it("clamps only when a resized source would extend beyond the image", () => {
    const layer = withRepairSource(newRepairLayer("one"), { x: .03, y: .03 })!;
    const next = withRepairRange(layer, { ...layer.mask, x1: .4, x2: .6, y1: .4, y2: .6 })!;
    expect(repairSource(next).x).toBeCloseTo(.1);
    expect(repairSource(next).y).toBeCloseTo(.1);
  });
  it("recognizes out-of-frame legacy sources without rewriting the recipe", () => {
    const layer = newRepairLayer("legacy"); layer.params.sourceOffsetX = .9;
    const before = JSON.stringify(layer);
    expect(repairSource(layer).x).toBe(1.4);
    expect(repairSourceWasClamped(layer)).toBe(true);
    expect(JSON.stringify(layer)).toBe(before);
  });
  it("excludes professional brush, linear, inverted and non-heal layers", () => {
    expect(isRepairLayer(createLocal("LOCAL_HEAL", "BRUSH"))).toBe(false);
    expect(isRepairLayer(createLocal("LOCAL_HEAL", "LINEAR"))).toBe(false);
    expect(isRepairLayer(createLocal("LOCAL_BLUR", "RADIAL"))).toBe(false);
    const layer = newRepairLayer("one"); layer.mask.inverted = true;
    expect(isRepairLayer(layer)).toBe(false);
    expect(withRepairRange(newRepairLayer("two"), layer.mask)).toBeNull();
  });
  it("round-trips independent repairs with explicit texture method", () => {
    const a = withRepairSource(newRepairLayer("a"), { x: .8, y: .3 })!;
    const b = withRepairSource(newRepairLayer("b"), { x: .2, y: .7 })!;
    const saved = JSON.parse(JSON.stringify([a, b]));
    expect(saved).toEqual([a, b]); expect(localLayersError(saved)).toBe("");
    expect(Object.keys(saved[0].params).sort()).toEqual(["amount", "method", "sourceOffsetX", "sourceOffsetY"]);
  });
});


describe("R43 repair method contract", () => {
  it.each(["TEXTURE_V1", "BOUNDARY_V1", "TEXTURE_V2", "BOUNDARY_V2"] as const)("keeps %s through sampling, resizing and serialization", method => {
    const original = newRepairLayer("versioned"); original.params.method = method;
    const before = JSON.stringify(original);
    const sampled = withRepairSource(original, { x: .8, y: .3 })!;
    const resized = withRepairRange(sampled, { ...sampled.mask, x1: .2, x2: .3, y1: .3, y2: .4 })!;
    expect(resized.params.method).toBe(method);
    const saved = JSON.parse(JSON.stringify(resized));
    expect(saved).toEqual(resized); expect(localLayersError([saved])).toBe("");
    expect(JSON.stringify(original)).toBe(before);
  });
  it("preserves omitted legacy method and rejects unsupported values even when disabled", () => {
    const legacy = newRepairLayer("old"); delete legacy.params.method;
    const before = JSON.stringify(legacy);
    expect(localLayersError([legacy])).toBe(""); expect(JSON.stringify(legacy)).toBe(before);
    for (const method of [null, undefined, true, 1, {}, [], "CLONE", "TEXTURE_V3", "BOUNDARY_V3"]) {
      const bad = { ...legacy, enabled: false, params: { ...legacy.params, amount: 0, method } };
      expect(localLayersError([bad])).not.toBe("");
    }
  });
});
