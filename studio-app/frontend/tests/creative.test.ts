import { describe, expect, it } from "vitest";
import { createLocal, createOverlay, detailError, overlaysError } from "../src/domain/creative";
import { recipeEditError, normalizeEditableRecipe } from "../src/domain/reshape";
import { localLayersError } from "../src/domain/mask-validation";
import { clone, defaultRecipe } from "../src/domain/recipe";
import { planRecipe, assistantPlans } from "../src/domain/assistant";
import type { Recipe } from "../src/api/types";
const kinds = ["LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL"] as const;
describe("R6 strict local contract", () => {
  for (const kind of kinds) {
    it(kind + " accepts all masks, disabled/zero and inclusive bounds", () => {
      for (const mask of ["RADIAL", "LINEAR", "BRUSH"] as const) {
        const layer = createLocal(kind, mask); expect(localLayersError([layer])).toBe("");
        layer.enabled = false; layer.params.amount = 0; expect(localLayersError([layer])).toBe("");
        layer.params.amount = 1;
        if (layer.kind === "LOCAL_BLUR") { layer.params.radius = .001; expect(localLayersError([layer])).toBe(""); layer.params.radius = .03; }
        if (layer.kind === "LOCAL_HEAL") { layer.params.sourceOffsetX = -1; layer.params.sourceOffsetY = 1; }
        expect(localLayersError([layer])).toBe("");
      }
    });
    it(kind + " requires every field and rejects all unknowns even disabled", () => {
      const layer = { ...createLocal(kind, "BRUSH"), enabled: false };
      for (const key of Object.keys(layer)) { const bad: any = clone(layer); delete bad[key]; expect(localLayersError([bad]), key).not.toBe(""); }
      for (const key of Object.keys(layer.params)) { const bad: any = clone(layer); delete bad.params[key]; expect(localLayersError([bad]), key).not.toBe(""); }
      for (const patch of [{ extra: 1 }, { version: true }, { version: "1" }, { enabled: 0 }, { id: "\u0085\u001c" }, { params: { ...layer.params, extra: 1 } }]) expect(localLayersError([{ ...layer, ...patch }])).not.toBe("");
      expect(localLayersError([layer, layer])).not.toBe("");
    });
    it(kind + " validates every numeric parameter without coercion or clamps", () => {
      const layer = createLocal(kind, "RADIAL");
      for (const [key, value] of Object.entries(layer.params)) if (typeof value === "number") for (const bad of [true, false, "0.5", null, undefined, NaN, Infinity, -Infinity, {}, [], -1.001, 1.001]) expect(localLayersError([{ ...layer, params: { ...layer.params, [key]: bad } }]), key + String(bad)).not.toBe("");
    });
  }
  it("shares the original layer and brush point budgets", () => {
    const layer = createLocal("LOCAL_HEAL", "BRUSH");
    if (layer.mask.kind !== "BRUSH") throw Error();
    layer.mask.strokes = Array.from({ length: 8 }, () => ({ mode: "ADD", radius: .05, hardness: 1, opacity: 1, points: Array.from({ length: 256 }, () => [.5, .5] as [number,number]) }));
    const full = Array.from({ length: 4 }, (_, i) => ({ ...layer, id: String(i) }));
    expect(localLayersError(full)).toBe(""); expect(localLayersError([...full, { ...layer, id: "extra" }])).toContain("8192");
    expect(localLayersError(Array.from({ length: 9 }, (_, i) => ({ ...createLocal("LOCAL_TINT", "BRUSH"), id: String(i) })))).toContain("8");
  });
  it("rejects invalid colors, luminance flags, blur radii and heal offsets at zero amount", () => {
    const tint = createLocal("LOCAL_TINT", "BRUSH");
    for (const color of ["#fff", "#ffffff00", "red", "https://example.com/a", null, 123]) expect(localLayersError([{ ...tint, params: { color, amount: 0, preserveLuminance: true } }])).not.toBe("");
    for (const preserveLuminance of ["true", 1, null]) expect(localLayersError([{ ...tint, params: { color: "#ffffff", amount: 0, preserveLuminance } }])).not.toBe("");
    for (const radius of [0, .0009, .0301]) expect(localLayersError([{ ...createLocal("LOCAL_BLUR", "BRUSH"), params: { amount: 0, radius } }])).not.toBe("");
  });
});
describe("Explicit boundary repair compatibility", () => {
  it.each(["TEXTURE_V1", "BOUNDARY_V1", "TEXTURE_V2", "BOUNDARY_V2"])("preserves %s on normalization without upgrading", method => {
    const layer = createLocal("LOCAL_HEAL", "RADIAL");
    const r = defaultRecipe(); r.localAdjustments = [{ ...layer, enabled: false, params: { ...layer.params, amount: 0, method } } as any];
    expect(recipeEditError(r)).toBe(""); const before = clone(r);
    normalizeEditableRecipe(r); expect(r).toEqual(before);
    (r.localAdjustments[0] as any).params.method = "BOUNDARY_V3";
    expect(recipeEditError(r)).not.toBe("");
  });
});
describe("R6 detail and overlays", () => {
  it.each([null, [], true, { unknown: 0 }, { denoise: true }, { clarity: "0" }, { denoise: NaN }, { clarity: Infinity }, { denoise: -.01 }, { clarity: 1.01 }, { superResolution: null }, { superResolution: { enabled: true } }, { superResolution: { scale: "2" } }, { superResolution: { scale: 3 } }, { superResolution: { modelId: "remote" } }, { superResolution: { extra: 0 } }])("rejects invalid detail %j", value => expect(detailError(value)).not.toBe(""));
  it("normalizes only omitted detail fields and known hex colors, preserving old defaults", () => {
    const r = defaultRecipe(); (r as any).detail = { denoise: .2, superResolution: {} }; delete (r as any).overlays;
    r.localAdjustments.push(createLocal("LOCAL_TINT", "RADIAL")); (r.localAdjustments[0] as any).params.color = "#abcdef";
    expect(recipeEditError(r)).toBe(""); normalizeEditableRecipe(r);
    expect(r.detail).toEqual({ denoise: .2, clarity: 0, superResolution: { enabled: false, scale: 2, modelId: null } }); expect(r.overlays).toEqual([]); expect((r.localAdjustments[0] as any).params.color).toBe("#ABCDEF");
    const old = defaultRecipe(); delete (old as any).detail; normalizeEditableRecipe(old); expect(old).toEqual(defaultRecipe());
  });
  it("keeps unknown data intact and rejects it before normalization", () => {
    for (const patch of [{ detail: { future: { model: "keep" } } }, { overlays: [{ future: true }] }, { detail: undefined }, { overlays: undefined }]) {
      const r = { ...defaultRecipe(), ...patch } as unknown as Recipe;
      const before = structuredClone(r); expect(recipeEditError(r)).not.toBe(""); normalizeEditableRecipe(r); expect(r).toEqual(before);
    }
  });
  it("accepts four vector shapes, inclusive bounds, Unicode text and up to sixteen layers", () => {
    const layers = [createOverlay(), ...(["STAR", "HEART", "CIRCLE", "RING"] as const).map(createOverlay)];
    expect(overlaysError(layers)).toBe("");
    const text: any = { ...createOverlay(), text: "😀".repeat(80), id: "😀".repeat(100), x: 0, y: 1, size: .05, rotation: -180, opacity: 0, enabled: false };
    expect(overlaysError([text])).toBe(""); text.text = "一\n二\n三"; text.size = 1; text.rotation = 180; text.opacity = 1; expect(overlaysError([text])).toBe("");
    text.text = "\ufeff"; expect(overlaysError([text])).toBe("");
    const full = Array.from({ length: 16 }, () => createOverlay("RING")); expect(overlaysError(full)).toBe(""); expect(overlaysError([...full, createOverlay()])).toContain("16");
  });
  it("requires exact fields on all overlay variants and rejects numeric coercion", () => {
    for (const layer of [createOverlay(), createOverlay("STAR")]) {
      for (const key of Object.keys(layer)) { const bad: any = { ...layer, enabled: false }; delete bad[key]; expect(overlaysError([bad]), key).not.toBe(""); }
      for (const key of ["x", "y", "size", "rotation", "opacity"]) for (const bad of [true, "0", null, undefined, NaN, Infinity, [], {}]) expect(overlaysError([{ ...layer, [key]: bad }]), key).not.toBe("");
      for (const patch of [{ future: 1 }, { id: " " }, { version: true }, { enabled: 0 }, { x: 1.001 }, { y: -.001 }, { size: .0499 }, { size: 1.01 }, { rotation: 181 }, { opacity: -1 }, { color: "#fff" }]) expect(overlaysError([{ ...layer, ...patch }])).not.toBe("");
      expect(overlaysError([layer, layer])).not.toBe("");
    }
  });
  it.each(["", " \u0085", "\u001c", "😀".repeat(81), "a\nb\nc\n"])("rejects invalid overlay text %j", text => expect(overlaysError([{ ...createOverlay(), text }])).not.toBe(""));
  it("rejects external fonts, unknown shapes and cross-variant fields", () => {
    expect(overlaysError([{ ...createOverlay(), font: "/font.ttf" }])).not.toBe(""); expect(overlaysError([{ ...createOverlay("STAR"), shape: "CUSTOM" }])).not.toBe(""); expect(overlaysError([{ ...createOverlay("HEART"), text: "hidden" }])).not.toBe("");
  });
  it("builds deterministic multi-step assistant recipes without mutating or removing earlier features", () => {
    const source = defaultRecipe(); source.localAdjustments.push(createLocal("LOCAL_TINT", "RADIAL")); source.overlays.push(createOverlay()); const before = clone(source);
    for (const plan of assistantPlans) { const a = planRecipe(source, plan.id); expect(a).toEqual(planRecipe(source, plan.id)); expect(a.steps.length).toBeGreaterThanOrEqual(4); expect(recipeEditError(a.recipe)).toBe(""); expect(a.recipe.overlays).toEqual(source.overlays); expect(a.recipe.localAdjustments).toEqual(source.localAdjustments); }
    expect(source).toEqual(before);
  });
});
