import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import type { Job } from "../src/api/types";
import { clone, recipeHash } from "../src/domain/recipe";
import { useEditor } from "../src/stores/editor";
import { useMasks } from "../src/stores/masks";
import { useWorkspace } from "../src/stores/workspace";
import { photoFixture } from "./face-detection.fixture";
let pinia: ReturnType<typeof createPinia>;
const points: [number, number][] = [[.15,.2],[.7,.2],[.7,.8],[.15,.8]];
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string,v: string) => storage.set(k,v), removeItem: (k: string) => storage.delete(k) });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network")));
  useWorkspace().projectId = "project"; useWorkspace().mode = "studio";
  vi.spyOn(api,"photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api,"revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api,"cancel").mockResolvedValue({} as Job);
  vi.spyOn(api,"draft").mockResolvedValue({ jobId:"preview", renderKey:"preview", revisionId:"p1-r0", previewQuality:"FAST" });
  vi.spyOn(api,"preview").mockResolvedValue({ jobId:"preview", renderKey:"preview", revisionId:"p1-r0", previewQuality:"EXACT" });
  await useEditor().open("p1");
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
const draft = () => clone(useEditor().active!.draft);
describe("R42 unfinished contours stay outside persisted drafts", () => {
  it("shows the pending contour controls without dirtying the recipe or history", () => {
    const editor = useEditor(), masks = useMasks(), before = draft();
    masks.addPolygon(); expect(masks.drawingLasso).toBe(true); expect(masks.selected?.mask.kind).toBe("POLYGON");
    expect(draft()).toEqual(before); expect(editor.active!.dirty).toBe(false); expect(editor.canUndoDraft).toBe(false);
  });
  it("Escape cancellation preserves the prior redo branch", () => {
    const editor = useEditor(), masks = useMasks(); editor.color("exposureEv", .4); const edited = draft(); editor.undoDraft();
    const before = draft(); masks.addPolygon(); masks.cancelLasso();
    expect(draft()).toEqual(before); expect(editor.canRedoDraft).toBe(true); expect(editor.canUndoDraft).toBe(false);
    editor.redoDraft(); expect(draft()).toEqual(edited);
  });
  it("closing a contour is exactly one undoable operation", () => {
    const editor = useEditor(), masks = useMasks(), before = draft(); masks.addPolygon(); masks.setPolygon(points);
    const committed = draft(); expect(committed.localAdjustments).toHaveLength(1); expect(masks.pendingLassoId).toBe("");
    editor.undoDraft(); expect(draft()).toEqual(before); expect(editor.canUndoDraft).toBe(false);
    editor.redoDraft(); expect(draft()).toEqual(committed);
  });
  it("pending feather and inversion settings never write the placeholder", () => {
    const masks = useMasks(), before = draft(); masks.addPolygon(); masks.setLassoFeather(.04); masks.invertPolygon();
    expect(draft()).toEqual(before); masks.setPolygon(points);
    expect(draft().localAdjustments[0]!.mask).toMatchObject({kind:"POLYGON",feather:.04,inverted:true,points});
    useEditor().undoDraft(); expect(draft()).toEqual(before); expect(useEditor().canUndoDraft).toBe(false);
  });
  it.each(["cancel", "finish", "remove", "removeById"])("%s discards temporary geometry without a history entry", method => {
    const masks = useMasks(), before = draft(); masks.addPolygon(); const id = masks.pendingLassoId;
    if(method === "cancel") masks.cancelLasso(); else if(method === "finish") masks.finishEditing(); else if(method === "remove") masks.remove(); else masks.removeById(id);
    expect(masks.pendingLassoId).toBe(""); expect(masks.layers).toHaveLength(0); expect(draft()).toEqual(before); expect(useEditor().canUndoDraft).toBe(false);
  });
  it("starting another mask drops the pending contour and adds only the requested mask", () => {
    const masks = useMasks(); masks.addPolygon(); masks.add("RADIAL");
    expect(draft().localAdjustments).toHaveLength(1); expect(draft().localAdjustments[0]!.mask.kind).toBe("RADIAL");
    expect(masks.pendingLassoId).toBe(""); useEditor().undoDraft(); expect(draft().localAdjustments).toEqual([]);
  });
  it("does not duplicate or reorder an unfinished contour into the recipe", () => {
    const masks = useMasks(), before = draft(); masks.addPolygon(); masks.duplicate(); masks.reorder(-1); masks.upgradeColor();
    expect(draft()).toEqual(before); expect(masks.layers).toHaveLength(1); expect(masks.pendingLassoId).not.toBe("");
  });
  it("switching modes discards only transient drawing", () => {
    const masks = useMasks(); masks.add("RADIAL"); const before = draft(); masks.addPolygon(); useWorkspace().mode = "creative";
    expect(masks.pendingLassoId).toBe(""); expect(draft()).toEqual(before); expect(masks.editing).toBe(false);
  });
  it("switching photos cannot carry a pending contour to another photo", async () => {
    const masks = useMasks(); masks.addPolygon(); const original = useEditor().documents.p1!.draft;
    await useEditor().open("p2"); expect(masks.pendingLassoId).toBe(""); expect(masks.layers).toHaveLength(0);
    expect(original.localAdjustments).toHaveLength(0); expect(draft().localAdjustments).toHaveLength(0);
  });
  it("redrawing an existing contour can be cancelled without losing its committed shape", () => {
    const masks = useMasks(); masks.addPolygon(); masks.setPolygon(points); const before = draft();
    masks.editPolygon(); masks.cancelLasso(); expect(draft()).toEqual(before); expect(masks.selected!.mask.kind).toBe("POLYGON");
    useEditor().undoDraft(); expect(draft().localAdjustments).toHaveLength(0);
  });
  it("redrawing reopens the overlay after viewing the rendered result", () => {
    const masks = useMasks(); masks.addPolygon(); masks.setPolygon(points); const before = draft();
    masks.finishEditing(); expect(masks.editing).toBe(false);
    masks.editPolygon(); expect(masks.editing).toBe(true); expect(masks.drawingLasso).toBe(true);
    masks.cancelLasso(); expect(draft()).toEqual(before);
  });
  it("rejecting a degenerate contour leaves a cancellable UI selection", () => {
    const masks = useMasks(), before = draft(); masks.addPolygon(); masks.setPolygon([[.1,.1],[.2,.2],[.3,.3]]);
    expect(draft()).toEqual(before); expect(masks.pendingLassoId).not.toBe(""); expect(masks.drawingLasso).toBe(true);
    masks.cancelLasso(); expect(useEditor().canUndoDraft).toBe(false);
  });
});
