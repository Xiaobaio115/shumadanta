import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import { useEditor } from "../src/stores/editor";
import { useMasks } from "../src/stores/masks";
import { useWorkspace } from "../src/stores/workspace";
import { usePortraitDetails } from "../src/stores/portrait-details";
import { useUi } from "../src/stores/ui";
import { clone, recipeHash } from "../src/domain/recipe";
import { createLocal } from "../src/domain/creative";
import { portraitDetailValue } from "../src/domain/portrait-details";
import { photoFixture } from "./face-detection.fixture";
import type { BrushStroke, Job, LocalColor } from "../src/api/types";
let pinia: ReturnType<typeof createPinia>;
const stroke: BrushStroke = { mode: "ADD", radius: .008, hardness: .55, opacity: 1, points: [[.4,.5],[.42,.5]] };
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  useWorkspace().projectId = "project"; useWorkspace().mode = "studio";
  vi.spyOn(api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(useUi(), "ask").mockResolvedValue("apply");
  await useEditor().open("p1");
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
describe("R35 professional manual portrait detail workflow", () => {
  it("opening writes nothing and each entry creates only an empty, undoable manual brush", () => {
    const editor = useEditor(), before = clone(editor.active!.draft), details = usePortraitDetails(), masks = useMasks();
    expect(editor.active!.draft).toEqual(before); expect(editor.active!.dirty).toBe(false);
    for (const kind of ["teeth", "eyes", "blush"] as const) {
      expect(details.start(kind)).toBe(true); expect(details.kind).toBe(kind);
      expect(details.selected!.mask).toEqual({ kind: "BRUSH", version: 1, strokes: [], inverted: false });
      expect(masks.editing).toBe(true); expect(masks.tool).toBe("add");
      expect(masks.brush.radius).toBeLessThanOrEqual(.035);
      editor.undoDraft(); expect(details.layers).toHaveLength(0); expect(editor.active!.draft).toEqual(before);
      editor.redoDraft(); expect(details.layers).toHaveLength(1);
      editor.undoDraft();
    }
  });
  it("uses existing manual stroke coverage and live parameter history, with no apply step", () => {
    const details = usePortraitDetails(), editor = useEditor(), masks = useMasks(); details.start("teeth");
    masks.appendStroke(clone(stroke));
    const drawn = clone(details.selected!), before = clone(editor.active!.draft);
    expect(details.setValue("saturation", -.7)).toBe(true);
    expect(details.selected!.mask).toEqual(drawn.mask);
    expect(portraitDetailValue(details.selected!, "saturation")).toBe(-.7);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    editor.redoDraft(); expect(portraitDetailValue(details.selected!, "saturation")).toBe(-.7);
    details.view(); expect(masks.editing).toBe(false);
    details.editRange(); expect(masks.editing).toBe(true); expect(masks.tool).toBe("add");
  });
  it("leaves earlier regions, legacy recipe fields and disabled layers intact", () => {
    const details = usePortraitDetails(), editor = useEditor(), masks = useMasks();
    const legacy = createLocal("LOCAL_TINT", "RADIAL");
    editor.update(recipe => { recipe.localAdjustments.push(legacy); recipe.colorNodes[0]!.params.exposureEv = .3; });
    details.start("eyes"); masks.appendStroke(clone(stroke));
    masks.change(layer => { layer.enabled = false; if (layer.kind === "LOCAL_COLOR") layer.params.temperatureOffset = .2; });
    const first = clone(details.selected!); details.start("blush");
    const secondId = details.selected!.id;
    expect(details.setColor("#ac526a")).toBe(true); const second = clone(details.selected!);
    expect(details.select(first.id)).toBe(true); expect(details.setValue("exposureEv", .4)).toBe(true);
    expect(details.selected!.enabled).toBe(false); expect(details.selected!.mask).toEqual(first.mask);
    expect((details.selected as LocalColor).params.temperatureOffset).toBe(.2);
    expect(details.layers.find(layer => layer.id === secondId)).toEqual(second);
    expect(editor.active!.draft.localAdjustments[0]).toEqual(legacy);
    expect(editor.active!.draft.colorNodes[0]!.params.exposureEv).toBe(.3);
  });
  it("counts all eight local layers and rejects overflow without changing the draft or selection", () => {
    const editor = useEditor(), details = usePortraitDetails(), masks = useMasks();
    editor.update(recipe => { recipe.localAdjustments = Array.from({ length: 8 }, (_, i) => ({ ...createLocal("LOCAL_BLUR", "BRUSH"), id: "old-" + i })); });
    const before = clone(editor.active!.draft), selected = masks.selectedId;
    expect(details.canAdd).toBe(false); expect(details.start("blush")).toBe(false);
    expect(editor.active!.draft).toEqual(before); expect(masks.selectedId).toBe(selected);
    expect(masks.message).toContain("最多8");
  });
  it("rejects invalid controls and cannot edit an unrelated currently selected layer", () => {
    const details = usePortraitDetails(), editor = useEditor(), masks = useMasks(); details.start("eyes");
    const before = clone(editor.active!.draft);
    expect(details.setValue("exposureEv", NaN)).toBe(false); expect(details.setValue("saturation", -.2)).toBe(false);
    expect(details.setColor("#123456")).toBe(false); expect(editor.active!.draft).toEqual(before);
    masks.addCreative("LOCAL_TINT", "BRUSH"); const unrelated = clone(editor.active!.draft);
    expect(details.selected).toBeUndefined(); expect(details.setValue("exposureEv", .2)).toBe(false);
    details.remove(); expect(editor.active!.draft).toEqual(unrelated);
  });
  it("preserves tint options during live colour/strength edits and allows delete undo/redo", () => {
    const details = usePortraitDetails(), masks = useMasks(), editor = useEditor(); details.start("blush");
    masks.appendStroke(clone(stroke));
    masks.change(layer => { layer.enabled = false; if (layer.kind === "LOCAL_TINT") layer.params.preserveLuminance = false; });
    const before = clone(details.selected!);
    expect(details.setColor("#b36675")).toBe(true); expect(details.setValue("amount", .4)).toBe(true);
    expect(details.selected!.enabled).toBe(false); expect(details.selected!.mask).toEqual(before.mask);
    const adjusted = clone(editor.active!.draft);
    details.remove(); expect(details.layers).toHaveLength(0);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(adjusted);
    editor.redoDraft(); expect(details.layers).toHaveLength(0);
  });
  it("cancels range editing on a mode switch and prevents professional edits in easy mode", () => {
    const details = usePortraitDetails(), masks = useMasks(), editor = useEditor(), ws = useWorkspace(); details.start("eyes");
    const before = clone(editor.active!.draft); ws.mode = "creative";
    expect(masks.editing).toBe(false); expect(details.canAdd).toBe(false);
    expect(details.start("teeth")).toBe(false); expect(details.setValue("exposureEv", .5)).toBe(false);
    expect(details.select(details.layers[0]!.id)).toBe(false); details.remove(); details.editRange();
    expect(masks.editing).toBe(false); expect(editor.active!.draft).toEqual(before);
    ws.mode = "studio"; expect(details.canAdd).toBe(true); expect(editor.active!.draft).toEqual(before);
  });
  it("does not transfer a region or late parameter action to another photo", async () => {
    const details = usePortraitDetails(), editor = useEditor(), masks = useMasks(); details.start("teeth");
    const id = details.selected!.id, before = clone(editor.active!.draft);
    await editor.open("p2");
    expect(masks.editing).toBe(false); expect(details.layers).toHaveLength(0);
    expect(details.select(id)).toBe(false); expect(details.setValue("exposureEv", .5)).toBe(false);
    expect(editor.documents.p1!.draft).toEqual(before); expect(editor.active!.draft.localAdjustments).toEqual([]);
  });
  it("respects existing save/conflict locks without modifying a selected region", () => {
    const details = usePortraitDetails(), editor = useEditor(); details.start("teeth");
    const before = clone(editor.active!.draft);
    for (const lock of ["busy", "conflict"] as const) {
      editor.active![lock] = true;
      expect(details.start("blush")).toBe(false); expect(details.setValue("exposureEv", .5)).toBe(false);
      details.remove(); expect(editor.active!.draft).toEqual(before);
      editor.active![lock] = false;
    }
  });
});
