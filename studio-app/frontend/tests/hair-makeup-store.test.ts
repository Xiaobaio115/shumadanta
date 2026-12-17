import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import type { Job } from "../src/api/types";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useMasks, layerName } from "../src/stores/masks";
import { useHairMakeup } from "../src/stores/hair-makeup";
import { hairLayer, isBackgroundSubject } from "../src/domain/hair-makeup";
import { clone, recipeHash } from "../src/domain/recipe";
import { photoFixture } from "./face-detection.fixture";
let pinia: ReturnType<typeof createPinia>;
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
  const ws = useWorkspace(); ws.projectId = "project";
  ws.capabilities = { tools: [{ toolId: "SUBJECT_SEGMENT", availability: "READY", implementationState: "IMPLEMENTED", reason: "" }], worker: {} };
  vi.spyOn(api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(api, "draft").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "FAST" });
  vi.spyOn(api, "preview").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "EXACT" });
  await useEditor().open("p1");
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
describe("automatic hair colour", () => {
  it("creates one semantic hair-only layer and one undo/redo entry", () => {
    const editor = useEditor(), hair = useHairMakeup(), before = clone(editor.active!.draft);
    expect(hair.change("#76503b", .45)).toBe(true);
    expect(hair.layer).toMatchObject(hairLayer("#76503B", .45));
    expect(useMasks().editing).toBe(false); expect(useMasks().showOverlay).toBe(false);
    expect(layerName(hair.layer!)).toBe("自动发色");
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    editor.redoDraft(); expect(hair.layer?.mask.classes).toEqual(["HAIR"]);
  });
  it("changes colour live without stacking or resetting manual edge/visibility settings", () => {
    const hair = useHairMakeup(); hair.change("#76503B", .45);
    hair.configure({ feather: .013, preserveLuminance: false, enabled: false });
    hair.change("#864552", .7);
    expect(useMasks().layers).toHaveLength(1);
    expect(hair.layer).toMatchObject({ enabled: false, mask: { feather: .013 }, params: { color: "#864552", amount: .7, preserveLuminance: false } });
    useEditor().undoDraft(); expect(hair.amount).toBe(.45);
  });
  it("returns from mask editing to the live result when reselecting or changing an existing hair colour", () => {
    const hair = useHairMakeup(), masks = useMasks(); hair.change("#76503B", .45);
    masks.add("RADIAL"); expect(masks.editing).toBe(true);
    hair.change("#76503B", .45);
    expect(masks.editing).toBe(false); expect(masks.showOverlay).toBe(false);
    expect(masks.selectedId).toBe("auto-hair");
    masks.locate(); hair.change("#864552", .65);
    expect(masks.editing).toBe(false); expect(hair.amount).toBe(.65);
  });
  it("shows the result after professional feather or visibility adjustments", () => {
    const hair = useHairMakeup(), masks = useMasks(); hair.change("#76503B", .45);
    masks.locate(); hair.configure({ feather: .012 });
    expect(masks.editing).toBe(false); expect(hair.layer!.mask.feather).toBe(.012);
    masks.locate(); hair.configure({ enabled: false });
    expect(masks.editing).toBe(false); expect(hair.layer!.enabled).toBe(false);
  });
  it("recognizes a restored recipe without volatile creation metadata", () => {
    const editor = useEditor(), hair = useHairMakeup();
    editor.update(r => { r.localAdjustments = [hairLayer("#864552", .6)]; });
    expect(hair.color).toBe("#864552"); hair.change("#56507d", .8);
    expect(hair.color).toBe("#56507D"); expect(useMasks().layers).toHaveLength(1);
  });
  it("does not create a history entry for the same colour and amount", () => {
    const hair = useHairMakeup(); hair.change("#76503B", .45); hair.change("#76503b", .45);
    useEditor().undoDraft(); expect(hair.layer).toBeUndefined();
  });
  it.each([["bad", .5], ["#76503B", NaN], ["#76503B", 2]] as const)("rejects invalid colour/amount %s %s without modifying a draft", (color, amount) => {
    const hair = useHairMakeup(), before = clone(useEditor().active!.draft);
    expect(hair.change(color, amount)).toBe(false); expect(hair.error).not.toBe("");
    expect(useEditor().active!.draft).toEqual(before);
  });
  it("rejects a full layer list atomically", () => {
    const masks = useMasks(); for (let i = 0; i < 8; i++) masks.add("RADIAL");
    const before = clone(useEditor().active!.draft);
    expect(useHairMakeup().change("#76503B", .5)).toBe(false);
    expect(useEditor().active!.draft).toEqual(before);
  });
  it("protects a reserved id occupied by a different layer", () => {
    useMasks().add("RADIAL"); useEditor().update(r => { r.localAdjustments[0]!.id = "auto-hair"; });
    const before = clone(useEditor().active!.draft);
    expect(useHairMakeup().change("#76503B", .5)).toBe(false);
    expect(useEditor().active!.draft).toEqual(before);
  });
  it("does not add a layer when the model is unavailable, but permits edits/removal of existing layers", () => {
    const hair = useHairMakeup(); useWorkspace().capabilities = null;
    expect(hair.change("#76503B", .5)).toBe(false);
    useEditor().update(r => { r.localAdjustments = [hairLayer("#76503B", .5)]; });
    expect(hair.change("#864552", .5)).toBe(true); expect(hair.remove()).toBe(true);
  });
  it("removes only automatic hair and restores a referenced background safely, with undo", () => {
    const hair = useHairMakeup(), masks = useMasks(), editor = useEditor();
    hair.change("#76503B", .5); masks.add("RADIAL");
    editor.update(r => { r.background = { mode: "TRANSPARENT", foregroundMaskId: "auto-hair", backgroundBlobId: null }; });
    const before = clone(editor.active!.draft); hair.remove();
    expect(masks.layers).toHaveLength(1); expect(editor.active!.draft.background.mode).toBe("KEEP");
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
  });
  it("keeps separate photos independent and clears a previous photo's error", async () => {
    const hair = useHairMakeup(); hair.change("#864552", .6); hair.change("bad", 0);
    await useEditor().open("p2");
    expect(hair.layer).toBeUndefined(); expect(hair.error).toBe(""); expect(hair.amount).toBe(.45);
    hair.change("#56507D", .2); await useEditor().open("p1");
    expect(hair.color).toBe("#864552"); expect(hair.amount).toBe(.6);
  });
  it("cannot accidentally broaden a hair layer into a whole-person tint", () => {
    const hair = useHairMakeup(), masks = useMasks(); hair.change("#76503B", .45);
    masks.setSubjectClasses([]); expect(hair.layer?.mask.classes).toEqual(["HAIR"]);
    useEditor().update(r => { const l = r.localAdjustments[0]!; if (l.mask.kind === "ALPHA") l.mask.classes = []; });
    expect(hair.change("#864552", .5)).toBe(false); expect(hair.error).toContain("选区已改变");
  });
  it("rejects invalid feather and blocks editing during a version operation", () => {
    const hair = useHairMakeup(); hair.change("#76503B", .45);
    expect(hair.configure({ feather: .1 })).toBe(false); expect(hair.configure({ feather: NaN })).toBe(false);
    useEditor().active!.busy = true;
    expect(hair.change("#864552", .5)).toBe(false); expect(hair.remove()).toBe(false); expect(hair.configure({ enabled: false })).toBe(false);
    expect(hair.layer!.enabled).toBe(true);
  });
  it("reports model failures without claiming a completed render", () => {
    const hair = useHairMakeup(); hair.change("#76503B", .45);
    useEditor().active!.previewError = "SUBJECT_NOT_FOUND";
    expect(hair.previewError).toContain("未识别到足够的头发");
  });
  it("background shortcuts accept only neutral whole-person alpha and never hair or partial classes", () => {
    const masks = useMasks(); masks.addSubject();
    expect(isBackgroundSubject(masks.layers[0]!)).toBe(true);
    expect(isBackgroundSubject(hairLayer("#76503B", .45))).toBe(false);
    masks.setSubjectClasses(["HAIR"]); expect(isBackgroundSubject(masks.layers[0]!)).toBe(false);
    masks.setSubjectClasses([]); masks.change(l => { l.mask.inverted = true; });
    expect(isBackgroundSubject(masks.layers[0]!)).toBe(false);
    masks.change(l => { l.mask.inverted = false; if (l.kind === "LOCAL_EXPOSURE") l.exposureEv = .5; });
    expect(isBackgroundSubject(masks.layers[0]!)).toBe(false);
  });
});
