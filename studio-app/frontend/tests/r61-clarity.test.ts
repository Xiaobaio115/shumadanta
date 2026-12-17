import { describe, expect, it, vi } from "vitest";
import { api } from "../src/api/client";
import { detailError, normalizeCreative } from "../src/domain/creative";
import { clone, defaultRecipe } from "../src/domain/recipe";
import { useTasks } from "../src/stores/tasks";
import { setupR7, openR7, flushPreview, previewJob } from "./r7.fixture";
setupR7();
describe("versioned protected clarity", () => {
  it("keeps omitted legacy parameters unchanged and preserves explicit protection", () => {
    const legacy=defaultRecipe(), before=clone(legacy);
    normalizeCreative(legacy);expect(legacy).toEqual(before);
    expect(Object.hasOwn(legacy.detail,"clarityMethod")).toBe(false);
    legacy.detail.clarityMethod="CLARITY_PROTECTED_V1";
    normalizeCreative(legacy);expect(legacy.detail.clarityMethod).toBe("CLARITY_PROTECTED_V1");
    expect(detailError(legacy.detail)).toBe("");
  });
  it.each([null,undefined,false,0,[],{},"", "LEGACY", "CLARITY_PROTECTED_V2"])("rejects explicit unsupported method %j", method => {
    expect(detailError({clarityMethod:method})).not.toBe("");
  });
  it("previews instantly at native quality and supports one-step undo/redo", async () => {
    const editor=await openR7(),doc=editor.active!,before=clone(doc.draft);
    editor.update(recipe=>{recipe.detail.clarity=.3;recipe.detail.clarityMethod="CLARITY_PROTECTED_V1";});
    expect(doc.dirty).toBe(true);await flushPreview();
    expect(vi.mocked(api.draft).mock.calls.at(-1)![6]).toBe("EXACT");
    expect(doc.draftPreviewQuality).toBe("FAST");
    useTasks().set(previewJob(doc.ticket!));expect(doc.previewQuality).toBe("EXACT");
    editor.undoDraft();expect(doc.draft).toEqual(before);
    editor.redoDraft();expect(doc.draft.detail.clarityMethod).toBe("CLARITY_PROTECTED_V1");
    await flushPreview();expect(doc.requestedPreviewQuality).toBe("EXACT");
  });
  it("zero amount disables processing without discarding the selected method", async () => {
    const editor=await openR7(),doc=editor.active!;
    editor.update(recipe=>{recipe.detail.clarity=.3;recipe.detail.clarityMethod="CLARITY_PROTECTED_V1";});await flushPreview();
    editor.update(recipe=>{recipe.detail.clarity=0;});await flushPreview();
    expect(vi.mocked(api.draft).mock.calls.at(-1)![6]).toBe("FAST");
    expect(doc.draft.detail.clarityMethod).toBe("CLARITY_PROTECTED_V1");
  });
  it("legacy clarity keeps the requested FAST preview", async () => {
    const editor=await openR7();editor.update(recipe=>{recipe.detail.clarity=.3;});await flushPreview();
    expect(vi.mocked(api.draft).mock.calls.at(-1)![6]).toBe("FAST");
    expect(editor.active!.draft.detail.clarityMethod).toBeUndefined();
  });
  it("explains service failure without leaking details and recovers on disabling", async () => {
    const editor=await openR7(),doc=editor.active!;
    editor.update(recipe=>{recipe.detail.clarity=.3;recipe.detail.clarityMethod="CLARITY_PROTECTED_V1";});await flushPreview();
    const job=previewJob(doc.ticket!);job.state="FAILED";job.errorCode="CLARITY_PROTECTED_UNAVAILABLE";job.artifacts=[];
    useTasks().set(job);expect(doc.previewError).toContain("保护细节");expect(doc.previewError).not.toContain("UNAVAILABLE");
    editor.update(recipe=>{delete recipe.detail.clarityMethod;});await flushPreview();useTasks().set(previewJob(doc.ticket!));
    expect(doc.previewError).toBe("");expect(doc.draft.detail.clarity).toBe(.3);
  });
});
