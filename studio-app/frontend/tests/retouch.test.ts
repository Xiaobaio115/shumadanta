import { describe, expect, it } from "vitest";
import type { LocalRetouch, SelectionMask } from "../src/api/types";
import { defaultRetouch, clone } from "../src/domain/recipe";
import { localLayersError, recipeMasksError, MASK_LIMITS } from "../src/domain/mask-validation";
import { layerName, layerSummary } from "../src/stores/masks";
const brush: SelectionMask = { kind: "BRUSH", version: 1, inverted: false, strokes: [] };
const layer = (): LocalRetouch => ({ id: "retouch-one", kind: "LOCAL_RETOUCH", version: 1, enabled: true, params: defaultRetouch(), mask: clone(brush) });

describe("R4 strict retouch contract", () => {
  it("accepts all three masks and inclusive parameter bounds, names retouch and keeps disabled background references", () => {
    const masks: SelectionMask[] = [brush, { kind: "RADIAL", x1: .2, y1: .2, x2: .8, y2: .8, feather: .5, inverted: false }, { kind: "LINEAR", x1: .2, y1: .5, x2: .8, y2: .5, feather: 0, inverted: true }];
    for (const mask of masks) {
      const l = { ...layer(), mask, enabled: false };
      expect(recipeMasksError({ localAdjustments: [l], background: { mode: "TRANSPARENT", foregroundMaskId: l.id, backgroundBlobId: null } })).toBe("");
      expect(layerName(l)).toContain("柔肤");
      expect(layerSummary(l)).toBe("已停用");
      for (const params of [defaultRetouch(), { amount: 0, radius: .001, detailProtection: 0 }, { amount: 1, radius: .03, detailProtection: 1 }])
        expect(localLayersError([{ ...l, params }])).toBe("");
    }
    expect(layerSummary(layer())).toBe("柔肤 35%");
  });
  it("rejects invalid types, numbers and exact-field violations even for zero amount or disabled layers", () => {
    for (const enabled of [true, false]) {
      const base = { ...layer(), enabled, params: { ...defaultRetouch(), amount: 0 } };
      for (const key of ["amount", "radius", "detailProtection"] as const) {
        const bad = [true, false, null, "0.5", NaN, Infinity, -Infinity, {}, [], key === "radius" ? .0009 : -.001, key === "radius" ? .0301 : 1.001];
        for (const value of bad) expect(localLayersError([{ ...base, params: { ...base.params, [key]: value } }]), key + ": " + String(value)).not.toBe("");
        const missing: Record<string, unknown> = { ...base.params }; delete missing[key];
        expect(localLayersError([{ ...base, params: missing }])).not.toBe("");
      }
      for (const patch of [{ params: null }, { params: { ...base.params, extra: 0 } }, { exposureEv: 0 }, { version: true }, { version: 1.1 }, { enabled: 1 }, { id: " " }])
        expect(localLayersError([{ ...base, ...patch }])).not.toBe("");
      for (const key of ["id", "kind", "version", "enabled", "params", "mask"]) {
        const missing: Record<string, unknown> = { ...base }; delete missing[key];
        expect(localLayersError([missing])).not.toBe("");
      }
    }
  });
  it("counts zero-strength and disabled retouch layers and strokes against the existing shared limits", () => {
    const point = [.5, .5] as [number, number];
    const stroke = { mode: "ADD" as const, radius: .05, hardness: .5, opacity: 1, points: Array.from({ length: MASK_LIMITS.strokePoints }, () => point) };
    const full = { ...layer(), enabled: false, params: { ...defaultRetouch(), amount: 0 }, mask: { ...brush, kind: "BRUSH" as const, version: 1 as const, strokes: Array.from({ length: 8 }, () => stroke) } };
    const layers = Array.from({ length: 4 }, (_, i) => ({ ...full, id: String(i) }));
    expect(localLayersError(layers)).toBe("");
    expect(localLayersError([...layers, { ...layer(), mask: { ...full.mask, strokes: [{ ...stroke, points: [point] }] } }])).toContain("8192");
    expect(localLayersError([{ ...full, mask: { ...full.mask, strokes: [...full.mask.strokes, { ...stroke, points: [point] }] } }])).toContain("2048");
    expect(localLayersError([{ ...full, mask: { ...full.mask, strokes: [{ ...stroke, points: [...stroke.points, point] }] } }])).toContain("256");
    expect(localLayersError([{ ...full, mask: { ...full.mask, strokes: Array.from({ length: 65 }, () => ({ ...stroke, points: [point] })) } }])).toContain("64");
    expect(localLayersError(Array.from({ length: 9 }, (_, i) => ({ ...layer(), id: String(i) })))).toContain("8");
    expect(localLayersError([layer(), layer()])).not.toBe("");
  });
});
