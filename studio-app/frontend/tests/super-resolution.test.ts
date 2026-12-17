import { describe, expect, it, vi } from "vitest";
import { detailError, normalizeCreative } from "../src/domain/creative";
import { framedSize, superResolutionPlan } from "../src/domain/super-resolution";
import { clone, defaultRecipe } from "../src/domain/recipe";
import { api } from "../src/api/client";
import { useTasks } from "../src/stores/tasks";
import { setupR7, openR7, flushPreview, previewJob } from "./r7.fixture";
setupR7();
describe("R28 real 2x contract and draft", () => {
  it.each([null, [], true, {enabled:1}, {enabled:true}, {enabled:true,modelId:"unknown"}, {enabled:false,modelId:"fsrcnn-x2-v1"}, {scale:true}, {scale:4}, {extra:0}])("rejects invalid config %j", bad => {
    expect(detailError({superResolution:bad})).not.toBe("");
  });
  it("preserves old defaults and requires versioned enabled model", async () => {
    const editor=await openR7();const r=clone(editor.active!.draft),before=clone(r);
    normalizeCreative(r);expect(r).toEqual(before);
    expect(detailError({superResolution:{enabled:true,modelId:"fsrcnn-x2-v1"}})).toBe("");
  });
  it("applies instantly, promotes FAST to EXACT, and preserves undo/redo", async () => {
    const editor=await openR7(),doc=editor.active!,original=clone(doc.draft);
    editor.update(r=>{r.detail.superResolution={enabled:true,scale:2,modelId:"fsrcnn-x2-v1"};});
    expect(doc.dirty).toBe(true);expect(editor.canUndoDraft).toBe(true);await flushPreview();
    expect(vi.mocked(api.draft).mock.calls.at(-1)![6]).toBe("EXACT");expect(doc.draftPreviewQuality).toBe("FAST");
    useTasks().set(previewJob(doc.ticket!));expect(doc.previewQuality).toBe("EXACT");
    editor.undoDraft();expect(doc.draft).toEqual(original);editor.redoDraft();expect(doc.draft.detail.superResolution.enabled).toBe(true);
    await flushPreview();expect(doc.requestedPreviewQuality).toBe("EXACT");
  });
  it("shows an actionable size limit and recovers when disabled", async () => {
    const editor=await openR7(),doc=editor.active!;
    editor.update(r=>{r.detail.superResolution={enabled:true,scale:2,modelId:"fsrcnn-x2-v1"};});await flushPreview();
    const failed=previewJob(doc.ticket!);failed.state="FAILED";failed.errorCode="SUPER_RESOLUTION_TOO_LARGE";failed.artifacts=[];useTasks().set(failed);
    expect(doc.previewError).toContain("请先裁剪");expect(doc.previewError).not.toContain("SUPER_RESOLUTION");
    editor.update(r=>{r.detail.superResolution={enabled:false,scale:2,modelId:null};r.colorNodes[0]!.params.exposureEv=.1;});await flushPreview();useTasks().set(previewJob(doc.ticket!));expect(doc.previewError).toBe("");
  });
  it("computes source-oriented cropped rotated dimensions consistently", async () => {
    const editor=await openR7(),r=clone(editor.active!.draft);
    r.framing.crop={x:.1,y:.2,width:.6,height:.7};r.framing.rotateQuarterTurns=1;
    expect(framedSize({width:97,height:63,orientation:1},r)).toEqual({width:45,height:59});
    expect(framedSize({width:97,height:63,orientation:6},r)).toEqual({width:45,height:59});
  });
});


describe("R78 live super-resolution budget plan", () => {
  const worker = {
    online: true,
    workers: [{
      capabilities: ["SUPER_RESOLUTION", "PREVIEW", "EXPORT"],
      decoders: ["JPEG", "RAW"],
      runtime: { limits: { max_pixels: 25_000_000, memory_bytes: 2 * 1024 ** 3 } },
    }],
  };
  it("predicts static image and memory limits before enabling and finds a safe centered crop", () => {
    const recipe = clone(defaultRecipe());
    const photo = { width: 3088, height: 2316, orientation: 1, isRaw: false, format: "JPEG" };
    const before = clone(recipe);
    const plan = superResolutionPlan(photo, recipe, worker)!;
    expect(plan.blocked).toBe(true);
    expect(plan.limit?.reason).toBe("pixels");
    expect(plan.outputPixels).toBe(plan.width * plan.height * 4);
    expect(plan.fit).not.toBeNull();
    expect(plan.fit!.width * plan.fit!.height).toBeLessThanOrEqual(plan.limit!.cropPixels);
    expect(recipe).toEqual(before);
    const cropped = clone(recipe);
    cropped.framing.crop = plan.fit!.crop;
    expect(superResolutionPlan(photo, cropped, worker)!.blocked).toBe(false);
  });
  it("keeps a smaller, resource-safe portrait available", () => {
    const plan = superResolutionPlan({ width: 1552, height: 2529, orientation: 1, isRaw: false, format: "JPEG" }, defaultRecipe(), worker)!;
    expect(plan.blocked).toBe(false);
    expect(plan.outputPixels).toBe(15_700_032);
  });
  it("uses the active decoder's budget and does not invent capacity when offline", () => {
    const photo = { width: 3088, height: 2316, orientation: 1, isRaw: false, format: "JPEG" };
    const rawOnly = { ...worker, workers: [{ ...worker.workers[0]!, decoders: ["RAW"] }] };
    expect(superResolutionPlan(photo, defaultRecipe(), rawOnly)!.limit).toBeNull();
    expect(superResolutionPlan(photo, defaultRecipe(), { ...worker, online: false })!.limit).toBeNull();
  });
  it("matches RAW and JPEG memory boundaries using the uncropped source", () => {
    const recipe = defaultRecipe();
    recipe.framing.crop = { x: .25, y: .25, width: .5, height: .5 };
    recipe.framing.rotateQuarterTurns = 1;
    for (const isRaw of [true, false]) {
      const photo = { width: 3088, height: 2316, orientation: 6, isRaw, format: isRaw ? "NEF" : "JPEG" };
      const full = 3088 * 2316;
      const capacity = structuredClone(worker);
      const limits = capacity.workers[0]!.runtime.limits;
      const cropArea = 1158 * 1544;
      limits.memory_bytes = 192 * 1024 ** 2 + full * (isRaw ? 64 : 32) + cropArea * 64;
      expect(superResolutionPlan(photo, recipe, capacity)).toMatchObject({ blocked: false, width: 1158, height: 1544, cropPixels: cropArea, outputPixels: cropArea * 4 });
      limits.memory_bytes--;
      const plan = superResolutionPlan(photo, recipe, capacity)!;
      expect(plan).toMatchObject({ blocked: true, limit: { reason: "memory", pixels: (cropArea - 1) * 4, cropPixels: cropArea - 1 } });
      const fit = plan.fit!;
      expect(fit.width * fit.height).toBeLessThan(cropArea);
      expect(fit.crop.x + fit.crop.width / 2).toBeCloseTo(.5);
      expect(fit.crop.y + fit.crop.height / 2).toBeCloseTo(.5);
    }
  });
  it("does not suggest cropping when the full source cannot be decoded", () => {
    const photo = { width: 6000, height: 4500, orientation: 1, isRaw: true, format: "RAW" };
    expect(superResolutionPlan(photo, defaultRecipe(), worker)).toMatchObject({ blocked: true, fit: null, limit: { reason: "source", cropPixels: 0 } });
  });
  it("honors the best compatible worker, including exact output boundaries", () => {
    const photo = { width: 100, height: 100, orientation: 1, isRaw: false, format: "JPEG" };
    const capacities = [39_999, 40_000].map(max_pixels => ({...worker.workers[0]!, runtime: { limits: { max_pixels } } }));
    expect(superResolutionPlan(photo, defaultRecipe(), { online: true, workers: capacities })?.blocked).toBe(false);
    capacities.pop();
    expect(superResolutionPlan(photo, defaultRecipe(), { online: true, workers: capacities })?.blocked).toBe(true);
  });
});
