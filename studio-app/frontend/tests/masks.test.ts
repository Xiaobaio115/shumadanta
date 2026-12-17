import type { LocalExposure, ManualMask } from "../src/api/types";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { reactive } from "vue";
import { defaultRecipe, clone } from "../src/domain/recipe";
import { validMask, drawnMask } from "../src/domain/masks";
import { useMasks } from "../src/stores/masks";
const state = vi.hoisted(() => ({
  editor: null as any,
  workspace: null as any,
}));
vi.mock("../src/stores/editor", () => ({ useEditor: () => state.editor }));
vi.mock("../src/stores/workspace", () => ({
  useWorkspace: () => state.workspace,
}));
let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  state.editor = reactive({
    canEdit: true,
    active: {
      draft: defaultRecipe(),
      basisId: "r0",
      originalUrl: "original",
      cropEditing: false,
    },
    update: vi.fn((mutator: any) => mutator(state.editor.active.draft)),
  });
  state.workspace = reactive({ photoId: "p1", mode: "studio" });
});
afterEach(() => disposePinia(pinia));
describe("manual masks", () => {
  it("keeps existing color and framing when adding and changing local light", () => {
    const masks = useMasks();
    state.editor.active.draft.colorNodes[0].params.exposureEv = 1.2;
    state.editor.active.draft.framing.rotateQuarterTurns = 3;
    const before = clone(state.editor.active.draft);
    masks.add("RADIAL");
    masks.change((n) => {
      (n as LocalExposure).exposureEv = -0.5;
      n.mask.inverted = true;
    });
    expect((masks.selected as LocalExposure).exposureEv).toBe(-0.5);
    expect(state.editor.active.draft.colorNodes).toEqual(before.colorNodes);
    expect(state.editor.active.draft.framing).toEqual(before.framing);
  });
  it("handles reverse radial drags and preserves directional gradients", () => {
    const masks = useMasks();
    masks.add("RADIAL");
    const base = masks.selected!.mask as ManualMask;
    expect(
      drawnMask(base, { x: 0.8, y: 0.7 }, { x: 0.2, y: 0.1 }),
    ).toMatchObject({ x1: 0.2, y1: 0.1, x2: 0.8, y2: 0.7 });
    expect(
      drawnMask(
        { ...base, kind: "LINEAR" },
        { x: 0.8, y: 0.7 },
        { x: 0.2, y: 0.1 },
      ),
    ).toMatchObject({ x1: 0.8, y1: 0.7, x2: 0.2, y2: 0.1 });
    expect(drawnMask(base, { x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 })).toBeNull();
    expect(validMask({ ...base, feather: Number.NaN })).toBe(false);
  });
  it("rejects degenerate coordinate entry without overwriting the previous mask", () => {
    const masks = useMasks();
    masks.add("RADIAL");
    const before = clone(masks.selected);
    masks.change((n) => {
      (n.mask as ManualMask).x2 = (n.mask as ManualMask).x1;
    });
    expect(masks.selected).toEqual(before);
    expect(masks.message).toContain("范围无效");
  });
  it("ends drawing on mode/photo/version changes while keeping shared draft layers", () => {
    const masks = useMasks();
    masks.add("LINEAR");
    expect(masks.editing).toBe(true);
    state.workspace.mode = "creative";
    expect(masks.editing).toBe(false);
    expect(masks.layers).toHaveLength(1);
    masks.editRange();
    state.editor.active.basisId = "r1";
    expect(masks.editing).toBe(false);
    masks.editRange();
    state.workspace.photoId = "p2";
    expect(masks.editing).toBe(false);
    masks.editRange();
    state.editor.canEdit = false;
    expect(masks.editing).toBe(false);
  });
  it("locates new and selected masks immediately and resets redraw mode", () => {
    const masks = useMasks();
    state.editor.active.originalUrl = "";
    masks.add("RADIAL");
    const first = masks.selectedId;
    expect(masks.editing).toBe(true);
    expect(masks.tool).toBe("transform");
    masks.tool = "draw";
    masks.showOverlay = false;
    masks.add("LINEAR");
    expect(masks.tool).toBe("transform");
    expect(masks.showOverlay).toBe(true);
    masks.editRange();
    expect(masks.editing).toBe(false);
    masks.select(first);
    expect(masks.selected!.mask.kind).toBe("RADIAL");
    expect(masks.editing).toBe(true);
    masks.select("missing");
    expect(masks.selectedId).toBe(first);
  });
  it("keeps the remaining selected mask visible after deletion and exits at zero", () => {
    const masks = useMasks();
    masks.add("RADIAL");
    masks.add("LINEAR");
    masks.remove();
    expect(masks.editing).toBe(true);
    expect(masks.selected!.mask.kind).toBe("RADIAL");
    masks.remove();
    expect(masks.editing).toBe(false);
    expect(masks.selected).toBeUndefined();
  });
  it("limits layers and disables mutations when document is blocked", () => {
    const masks = useMasks();
    for (let i = 0; i < 10; i++) masks.add("RADIAL");
    expect(masks.layers).toHaveLength(8);
    expect(new Set(masks.layers.map((n) => n.id)).size).toBe(8);
    const before = clone(masks.layers);
    state.editor.canEdit = false;
    masks.remove();
    masks.change((n) => {
      (n as LocalExposure).exposureEv = 4;
    });
    expect(masks.layers).toEqual(before);
    state.editor.canEdit = true;
    masks.remove();
    expect(masks.layers).toHaveLength(7);
  });
});

describe("R3 mask operations (mock editor)", () => {
  it("selects restored layers without losing an existing selection on draft replacement", () => {
    const m = useMasks();
    state.editor.canEdit = false;
    const restored = defaultRecipe();
    restored.localAdjustments = [{ id: "restored", kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: .6, mask: { kind: "RADIAL", x1: .2, y1: .2, x2: .8, y2: .8, feather: .7, inverted: false } }];
    state.editor.canEdit = true;
    state.editor.active.draft = restored;
    expect(m.selectedId).toBe("restored");
    m.locate(); expect(m.editing).toBe(true);
    m.add("BRUSH"); const selected = m.selectedId;
    state.editor.active.draft = clone(state.editor.active.draft);
    expect(m.selectedId).toBe(selected);
    state.editor.active.draft.localAdjustments = [restored.localAdjustments[0]];
    expect(m.selectedId).toBe("restored");
    state.editor.active.draft.localAdjustments = [];
    expect(m.selected).toBeUndefined(); expect(m.editing).toBe(false);
  });
  it("creates empty zero-color brush; validates strokes and keeps previous settings", () => {
    const m = useMasks(); m.add("BRUSH");
    expect(m.selected).toMatchObject({ kind: "LOCAL_COLOR", params: { exposureEv: 0, saturation: 0 }, mask: { kind: "BRUSH", strokes: [] } });
    m.appendStroke({ mode: "ADD", radius: .05, hardness: .3, opacity: .4, points: [[.2,.3]] });
    m.brush.radius = .1;
    expect(m.selected!.mask).toMatchObject({ strokes: [{ radius: .05, hardness: .3, opacity: .4 }] });
    const before = clone(m.selected); m.appendStroke({ mode: "ERASE", radius: .001, hardness: 1, opacity: 1, points: [[.2,.3]] });
    expect(m.selected).toEqual(before); expect(m.message).toContain("半径");
    m.undoStroke(); expect(m.selected!.mask).toMatchObject({ strokes: [] });
  });
  it("upgrades legacy exposure without changing ID, mask or global color", () => {
    const m = useMasks(); m.add("LINEAR"); const old = clone(m.selected!); m.upgradeColor();
    expect(m.selected).toMatchObject({ id: old.id, kind: "LOCAL_COLOR", mask: old.mask, params: { exposureEv: .5, tint: 0 } });
    m.color("temperatureOffset", .4); expect(m.selected).toMatchObject({ params: { temperatureOffset: .4 } });
    m.color("tint", 2); expect(m.selected).toMatchObject({ params: { tint: 0 } });
  });
  it("copies with new ID, sorts, and removes referenced source with atomic KEEP", () => {
    const m = useMasks(); m.add("BRUSH"); const source = m.selectedId;
    m.background({ mode: "TRANSPARENT", foregroundMaskId: source, backgroundBlobId: null });
    m.duplicate(); const copy = m.selectedId; expect(copy).not.toBe(source); expect(m.layers.map(l => l.id)).toEqual([source,copy]);
    expect(state.editor.active.draft.background.foregroundMaskId).toBe(source);
    m.reorder(-1); expect(m.layers.map(l => l.id)).toEqual([copy,source]);
    m.select(source); m.remove(); expect(state.editor.active.draft.background.mode).toBe("KEEP");
    expect(m.layers.map(l => l.id)).toEqual([copy]);
  });
  it("rejects a copy that would exceed the recipe point budget even when disabled", () => {
    const m = useMasks();
    for (let i=0;i<4;i++) {
      m.add("BRUSH");
      for (let j=0;j<8;j++) m.appendStroke({ mode: "ADD", radius: .05, hardness: .5, opacity: 1, points: Array.from({ length:256 }, () => [.5,.5]) });
      m.change(l => { l.enabled = false; });
    }
    expect(m.totalPoints).toBe(8192); m.duplicate(); expect(m.layers).toHaveLength(4); expect(m.message).toContain("8192");
  });
});
