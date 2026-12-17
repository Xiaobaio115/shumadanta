import { describe, expect, it } from "vitest";
import { clone, defaultRecipe } from "../src/domain/recipe";
import { localLayersError, recipeMasksError } from "../src/domain/mask-validation";
import { createLocal } from "../src/domain/creative";
import { isPortraitDetail, newPortraitDetail, portraitDetailKind, portraitDetailFields, withPortraitDetailValue, withPortraitDetailColor } from "../src/domain/portrait-details";
import type { LocalColor, LocalTint } from "../src/api/types";

describe("R35 manual portrait details recipe", () => {
  it("creates supported v2 local layers with empty, non-inverted manual coverage and no invented semantic metadata", () => {
    const layers = (["teeth", "eyes", "blush"] as const).map(kind => newPortraitDetail(kind, "region-1"));
    expect(localLayersError(layers)).toBe("");
    expect(recipeMasksError({ ...defaultRecipe(), localAdjustments: layers })).toBe("");
    expect(new Set(layers.map(layer => layer.id)).size).toBe(3);
    for (const layer of layers) {
      expect(layer.mask).toEqual({ kind: "BRUSH", version: 1, inverted: false, strokes: [] });
      expect(Object.keys(layer).sort()).toEqual(["enabled", "id", "kind", "mask", "params", "version"]);
    }
    const teeth = layers[0] as LocalColor, eyes = layers[1] as LocalColor, blush = layers[2] as LocalTint;
    expect(teeth.kind).toBe("LOCAL_COLOR"); expect(teeth.params.saturation).toBeLessThan(0);
    expect(teeth.params.exposureEv).toBeLessThanOrEqual(.2);
    expect(eyes.kind).toBe("LOCAL_COLOR"); expect(eyes.params.exposureEv).toBeLessThanOrEqual(.2);
    expect(blush.kind).toBe("LOCAL_TINT"); expect(blush.params.amount).toBeLessThanOrEqual(.2);
    expect(blush.params.preserveLuminance).toBe(true);
  });
  it("does not claim unrelated or mismatched legacy layers as teeth, eyes or blush", () => {
    expect(isPortraitDetail(undefined)).toBe(false);
    expect(isPortraitDetail(createLocal("LOCAL_TINT", "BRUSH"))).toBe(false);
    const teeth = newPortraitDetail("teeth", "a");
    expect(portraitDetailKind(teeth)).toBe("teeth");
    expect(portraitDetailKind({ ...teeth, id: "manual-portrait-teeth-" })).toBeNull();
    expect(portraitDetailKind({ ...teeth, id: "manual-portrait-blush-a" })).toBeNull();
    expect(portraitDetailKind({ ...teeth, id: "auto-lip-face-1-upper" })).toBeNull();
  });
  it("updates only the requested parameter without losing manually edited geometry or disabled state", () => {
    const layer = newPortraitDetail("teeth", "a") as LocalColor;
    layer.enabled = false; layer.params.temperatureOffset = .23;
    layer.mask = { kind: "POLYGON", version: 1, points: [[.2,.3],[.4,.3],[.3,.4]], feather: .01, inverted: false };
    const before = clone(layer), next = withPortraitDetailValue(layer, "saturation", -.7)! as LocalColor;
    expect(layer).toEqual(before);
    expect(next).toEqual({ ...before, params: { ...before.params, saturation: -.7 } });
    expect(localLayersError([next])).toBe("");
  });
  it("rejects non-finite, out-of-control-range and cross-tool parameters without mutating input", () => {
    const teeth = newPortraitDetail("teeth", "a"), eyes = newPortraitDetail("eyes", "b"), blush = newPortraitDetail("blush", "c");
    const before = clone([teeth, eyes, blush]);
    for (const value of [NaN, Infinity, -Infinity, -1, 1.01]) expect(withPortraitDetailValue(teeth, "exposureEv", value)).toBeNull();
    expect(withPortraitDetailValue(teeth, "saturation", .01)).toBeNull();
    expect(withPortraitDetailValue(eyes, "saturation", -.2)).toBeNull();
    expect(withPortraitDetailValue(teeth, "amount", .2)).toBeNull();
    expect(withPortraitDetailValue(blush, "contrast", .2)).toBeNull();
    expect([teeth, eyes, blush]).toEqual(before);
  });
  it("preserves blush strength, custom mask, luminance option and disabled state when changing a valid colour", () => {
    const layer = newPortraitDetail("blush", "a") as LocalTint;
    layer.enabled = false; layer.params.preserveLuminance = false; layer.params.amount = .43;
    const next = withPortraitDetailColor(layer, "#AC526A")!;
    expect(next).toEqual({ ...layer, params: { ...layer.params, color: "#AC526A" } });
    expect(layer.params.color).not.toBe(next.params.color);
    expect(localLayersError([next])).toBe("");
    for (const color of ["red", "#fff", "#123456ff", "#zzzzzz"]) expect(withPortraitDetailColor(layer, color)).toBeNull();
    expect(withPortraitDetailColor(newPortraitDetail("eyes", "b"), "#123456")).toBeNull();
  });
  it("keeps every exposed control endpoint valid for existing recipe validation", () => {
    for (const kind of ["teeth", "eyes", "blush"] as const) {
      const layer = newPortraitDetail(kind, "a");
      for (const field of portraitDetailFields(kind)) for (const value of [field.min, field.max]) {
        const next = withPortraitDetailValue(layer, field.key, value);
        expect(next).not.toBeNull(); expect(localLayersError([next!])).toBe("");
      }
    }
  });
});
