import type { AlphaMask, BrushStroke, LocalExposure } from "../src/api/types";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { reactive } from "vue";
import { defaultRecipe, clone } from "../src/domain/recipe";
import { backgroundError, localLayersError, maskError } from "../src/domain/mask-validation";
import { useMasks } from "../src/stores/masks";

const state = vi.hoisted(() => ({ editor: null as any, workspace: null as any }));
vi.mock("../src/stores/editor", () => ({ useEditor: () => state.editor }));
vi.mock("../src/stores/workspace", () => ({ useWorkspace: () => state.workspace }));

let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  state.editor = reactive({
    canEdit: true,
    active: { draft: defaultRecipe(), basisId: "r0", originalUrl: "original", cropEditing: false },
    update: vi.fn((mutator: any) => mutator(state.editor.active.draft)),
  });
  state.workspace = reactive({ photoId: "p1", mode: "studio" });
});
afterEach(() => disposePinia(pinia));

const alpha = (over: Partial<AlphaMask> = {}): AlphaMask =>
  ({ kind: "ALPHA", version: 1, inverted: false, feather: .01, classes: [], ...over }) as AlphaMask;

describe("ALPHA subject mask validation", () => {
  it("accepts whole-subject and single-class masks", () => {
    expect(maskError(alpha())).toBe("");
    expect(maskError(alpha({ classes: ["HAIR"] }))).toBe("");
    expect(maskError(alpha({ classes: ["HAIR", "CLOTHES", "FACE_SKIN"] }))).toBe("");
  });
  it("rejects unknown classes, out-of-range feather, extra fields and bad inversion", () => {
    expect(maskError(alpha({ classes: ["SKY" as never] }))).toContain("类别");
    expect(maskError(alpha({ classes: ["HAIR", "HAIR", "HAIR", "HAIR", "HAIR", "HAIR"] }))).toContain("类别");
    expect(maskError(alpha({ feather: .5 }))).toContain("羽化");
    expect(maskError({ ...alpha(), alphaTable: "leak" })).toContain("格式");
    expect(maskError({ ...alpha(), inverted: "no" })).toContain("格式");
  });
  it("never lets a server-side alpha table into a user recipe", () => {
    const layer = { id: "s", kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: 0, mask: { ...alpha(), alphaTable: "leak" } };
    expect(localLayersError([layer])).not.toBe("");
  });
});

describe("addSubject", () => {
  it("creates a zero-exposure ALPHA layer and selects it", () => {
    const masks = useMasks();
    const id = masks.addSubject();
    expect(id).toMatch(/^subject-/);
    const layer = masks.layers[0] as LocalExposure;
    expect(layer).toMatchObject({ id, kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: 0 });
    expect(layer.mask).toMatchObject({ kind: "ALPHA", version: 1, inverted: false, feather: 0, classes: [] });
    expect(masks.selectedId).toBe(id);
    expect(masks.editing).toBe(false);
    expect(masks.sampling).toBe(false);
    expect(masks.message).toContain("本机模型");
    expect(localLayersError(masks.layers)).toBe("");
  });
  it("keeps requested semantic classes", () => {
    const masks = useMasks();
    masks.addSubject(["HAIR", "CLOTHES"]);
    expect((masks.layers[0]!.mask as AlphaMask).classes).toEqual(["HAIR", "CLOTHES"]);
  });
  it.each([1, 2, 3, 4] as const)("R34 keeps persisted feather and background for ALPHA v%s", (version) => {
    const oldMask = { kind: "ALPHA", version, inverted: false, feather: .01, classes: [],
      ...(version >= 2 ? { strokes: [] } : {}),
      ...(version >= 3 ? { offsetX: .03, offsetY: -.02 } : {}),
      ...(version === 4 ? { scale: 1.1, rotation: 5 } : {}) } as AlphaMask;
    const oldLayer: LocalExposure = { id: "legacy-subject", kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: 0, mask: oldMask };
    state.editor.active.draft.localAdjustments = [oldLayer];
    state.editor.active.draft.background = { mode: "IMAGE", foregroundMaskId: oldLayer.id, backgroundBlobId: "legacy-background", positionX: .9, positionY: .5 };
    const oldJson = JSON.stringify(state.editor.active.draft);
    const masks = useMasks();
    masks.select(oldLayer.id);
    expect(JSON.stringify(state.editor.active.draft)).toBe(oldJson);
    const oldBackground = JSON.stringify(state.editor.active.draft.background);
    const oldLayerJson = JSON.stringify(masks.layers[0]);
    masks.addSubject(["HAIR"]);
    expect(JSON.stringify(masks.layers[0])).toBe(oldLayerJson);
    expect(JSON.stringify(state.editor.active.draft.background)).toBe(oldBackground);
    expect(masks.layers[1]!.mask).toMatchObject({ kind: "ALPHA", feather: 0, classes: ["HAIR"] });
  });
  it("stops at eight layers and refuses when the editor is locked", () => {
    const masks = useMasks();
    for (let i = 0; i < 8; i++) expect(masks.addSubject()).not.toBe("");
    expect(masks.layers).toHaveLength(8);
    expect(masks.addSubject()).toBe("");
    expect(masks.message).toContain("最多8个蒙版");
    state.editor.canEdit = false;
    expect(masks.addSubject()).toBe("");
  });
  it("can drive a transparent background without touching the source recipe", () => {
    const masks = useMasks();
    const id = masks.addSubject();
    masks.background({ mode: "TRANSPARENT", foregroundMaskId: id, backgroundBlobId: null });
    expect(state.editor.active.draft.background).toEqual({ mode: "TRANSPARENT", foregroundMaskId: id, backgroundBlobId: null });
    expect(backgroundError(state.editor.active.draft.background, masks.layers)).toBe("");
    expect(masks.layers).toHaveLength(1);
    expect((masks.layers[0]!.mask as AlphaMask).classes).toEqual([]);
  });
});

describe("setSubjectClasses", () => {
  it("dedupes and applies a fixed semantic order", () => {
    const masks = useMasks();
    masks.addSubject();
    masks.setSubjectClasses(["CLOTHES", "HAIR", "CLOTHES", "FACE_SKIN"]);
    expect((masks.layers[0]!.mask as AlphaMask).classes).toEqual(["HAIR", "FACE_SKIN", "CLOTHES"]);
    expect(localLayersError(masks.layers)).toBe("");
  });
  it("treats an empty selection as the whole subject", () => {
    const masks = useMasks();
    masks.addSubject(["HAIR", "CLOTHES"]);
    masks.setSubjectClasses([]);
    expect((masks.layers[0]!.mask as AlphaMask).classes).toEqual([]);
  });
  it("does nothing on a non-ALPHA layer", () => {
    const masks = useMasks();
    masks.add("RADIAL");
    const before = JSON.stringify(masks.layers[0]);
    const calls = (state.editor.update as any).mock.calls.length;
    masks.setSubjectClasses(["HAIR"]);
    expect(JSON.stringify(masks.layers[0])).toBe(before);
    expect((state.editor.update as any).mock.calls.length).toBe(calls);
  });
  it("does not rewrite an unchanged selection", () => {
    const masks = useMasks();
    masks.addSubject(["HAIR"]);
    const calls = (state.editor.update as any).mock.calls.length;
    masks.setSubjectClasses(["HAIR", "HAIR"]);
    expect((state.editor.update as any).mock.calls.length).toBe(calls);
  });
});

describe("R19 model mask refinement", () => {
  const stroke = { mode: "ERASE" as const, radius: .04, hardness: .5, opacity: 1, points: [[.5, .5]] as [number, number][] };
  function ready() {
    state.workspace.capabilities = { tools: [{ toolId: "MASK_REFINE", availability: "READY" }] };
    const masks = useMasks(); masks.addSubject(); masks.alphaReady = true; return masks;
  }
  it("uses explicit v2 and rejects missing, unknown, invalid or v1 strokes", () => {
    expect(maskError(alpha({ version: 2, strokes: [stroke] }))).toBe("");
    for (const value of [alpha({ strokes: [] }), alpha({ version: 2 }), alpha({ version: 2, strokes: [{ ...stroke, radius: 0 }] }), { ...alpha({ version: 2, strokes: [] }), alphaTable: [] }]) expect(maskError(value)).not.toBe("");
  });
  it("counts alpha repair points toward the same layer and photo budgets", () => {
    const big = { ...stroke, points: Array.from({ length: 256 }, (): [number, number] => [.5,.5]) };
    const m=alpha({ version: 2, strokes: Array.from({ length: 8 }, () => big) });
    expect(maskError(m)).toBe("");
    expect(maskError({ ...m, strokes: [...m.strokes!, big] })).toContain("2048");
    const layers=Array.from({ length: 5 }, (_,i) => ({ id: "s"+i, kind: "LOCAL_EXPOSURE", enabled: false, version: 1, exposureEv: 0, mask: m }));
    expect(localLayersError(layers)).toContain("8192");
  });
  it("commits, withdraws and restores a repair without altering layer settings", () => {
    const masks=ready(); const before=JSON.parse(JSON.stringify(masks.selected));
    masks.refineAlpha("erase"); expect(masks.tool).toBe("erase");
    masks.appendStroke(stroke);
    expect(masks.selected!.mask).toMatchObject({ version: 2, strokes: [stroke] });
    expect(masks.pointCount).toBe(1);
    masks.undoStroke(); expect(masks.pointCount).toBe(0);
    masks.appendStroke(stroke); masks.resetAlpha();
    expect(masks.selected).toEqual(before);
  });
  it("blocks first strokes until the real selection is loaded and capability is ready", () => {
    const masks=ready(); const before=JSON.parse(JSON.stringify(masks.selected));
    masks.alphaReady=false; masks.appendStroke(stroke); expect(masks.selected).toEqual(before);
    masks.alphaReady=true; state.workspace.capabilities.tools=[];
    masks.appendStroke(stroke); expect(masks.selected).toEqual(before);
  });
  it("keeps existing repairs in easy mode but does not expose professional painting", () => {
    const masks=ready(); masks.appendStroke(stroke); const before=JSON.parse(JSON.stringify(masks.selected));
    state.workspace.mode="creative";
    expect(masks.canRefineAlpha).toBe(false);
    masks.appendStroke(stroke); masks.undoStroke(); masks.resetAlpha(); masks.refineAlpha("add");
    expect(masks.selected).toEqual(before); expect(masks.editing).toBe(false);
  });
  it("keeps repairs when semantic categories change and cloning does not share strokes", () => {
    const masks=ready(); masks.appendStroke(stroke); masks.setSubjectClasses(["HAIR"]);
    expect((masks.selected!.mask as AlphaMask).strokes).toEqual([stroke]);
    const first=masks.selectedId; masks.duplicate(); masks.undoStroke();
    expect((masks.layers.find(l=>l.id===first)!.mask as AlphaMask).strokes).toEqual([stroke]);
  });
});

describe("ALPHA translation store", () => {
  function setup() {
    state.workspace.capabilities={tools:[{toolId:"MASK_TRANSFORM",availability:"READY"},{toolId:"MASK_REFINE",availability:"READY"}]};
    const masks=useMasks(); masks.addSubject(); masks.locate(); masks.alphaReady=true; return masks;
  }
  it("moves instantly, then stores repairs in model coordinates and resets position independently",()=>{
    const masks=setup();masks.moveAlphaTo("offsetX",.8);
    masks.appendStroke({mode:"ADD",radius:.1,hardness:1,opacity:1,points:[[.1,.5]]});
    const current=()=>masks.selected!.mask as AlphaMask;
    expect(current()).toMatchObject({version:3,offsetX:.8,offsetY:0});
    expect(current().strokes![0]!.points[0]![0]).toBeCloseTo(-.7);
    const repairs=structuredClone(JSON.parse(JSON.stringify(current().strokes)));
    masks.resetAlphaPosition();expect(current().offsetX).toBe(0);expect(current().strokes).toEqual(repairs);
    masks.moveAlphaTo("offsetY",-.2);masks.resetAlpha();expect(current()).toMatchObject({version:3,offsetY:-.2,strokes:[]});
  });
  it("does not accept movement in easy mode, while busy, or on an old service",()=>{
    const masks=setup();const original=JSON.stringify(masks.selected!.mask);
    state.workspace.mode="easy";masks.moveAlphaTo("offsetX",.2);expect(JSON.stringify(masks.selected!.mask)).toBe(original);
    state.workspace.mode="studio";state.editor.canEdit=false;masks.moveAlphaTo("offsetX",.2);expect(JSON.stringify(masks.selected!.mask)).toBe(original);
    state.editor.canEdit=true;state.workspace.capabilities.tools=[];masks.moveAlphaTo("offsetX",.2);expect(JSON.stringify(masks.selected!.mask)).toBe(original);
  });
  it("blocks every repair control for a moved mask when only the old repair service is available",()=>{
    const masks=setup();masks.moveAlphaTo("offsetX",.2);
    masks.appendStroke({mode:"ADD",radius:.1,hardness:1,opacity:1,points:[[.4,.5]]});
    const before=JSON.stringify(masks.selected!.mask);
    state.workspace.capabilities.tools=[{toolId:"MASK_REFINE",availability:"READY"}];
    expect(masks.canRefineAlpha).toBe(false);expect(masks.canStartStroke).toBe(false);
    masks.undoStroke();masks.resetAlpha();masks.refineAlpha("erase");
    expect(JSON.stringify(masks.selected!.mask)).toBe(before);
  });
  it("invalid values do not mutate draft, and unrelated layer/background settings survive",()=>{
    const masks=setup();const id=masks.selectedId;
    state.editor.active.draft.background={mode:"TRANSPARENT",foregroundMaskId:id,backgroundBlobId:null};
    masks.addSubject(["HAIR"]);const hair=masks.selectedId;masks.select(id);
    masks.moveAlphaTo("offsetX",NaN);expect(masks.message).toContain("100%");expect((masks.selected!.mask as AlphaMask).version).toBe(1);
    masks.moveAlphaTo("offsetX",.25);expect(state.editor.active.draft.background.foregroundMaskId).toBe(id);
    expect(masks.layers.find(l=>l.id===hair)!.mask).toMatchObject({version:1,classes:["HAIR"]});
  });
});


describe("R29 affine store", () => {
  const stroke = {mode:"ADD" as const,radius:.1,hardness:1,opacity:1,points:[[.2,.7]] as [number,number][]};
  function ready() {
    state.workspace.capabilities={tools:["MASK_AFFINE","MASK_TRANSFORM","MASK_REFINE"].map(toolId=>({toolId,availability:"READY"}))};
    const masks=useMasks(); masks.addSubject();masks.locate();masks.alphaReady=true;return masks;
  }
  it("writes immediately and repairs, translation and resets preserve the transform version",()=>{
    const masks=ready();masks.setAlphaAffine("rotation",90);masks.setAlphaAffine("scale",.5);
    masks.alphaReady=true;masks.appendStroke(stroke,2);
    const current=()=>masks.selected!.mask as AlphaMask;
    expect(current()).toMatchObject({version:4,rotation:90,scale:.5});
    expect(current().strokes![0]!.radius).toBe(.2);
    expect(current().strokes![0]!.points[0]![0]).toBeCloseTo(.7);
    expect(current().strokes![0]!.points[0]![1]).toBeCloseTo(1.7);
    masks.moveAlphaTo("offsetX",.2);masks.resetAlphaPosition(); expect(current()).toMatchObject({version:4,rotation:90,scale:.5,offsetX:0});
    masks.resetAlpha();expect(current()).toMatchObject({version:4,rotation:90,scale:.5,strokes:[]});
    masks.alphaReady=true;masks.appendStroke(stroke,2);const repairs=JSON.stringify(current().strokes);
    masks.resetAlphaAffine();expect(current()).toMatchObject({version:4,rotation:0,scale:1,offsetX:0,offsetY:0}); expect(JSON.stringify(current().strokes)).toBe(repairs);
  });
  it("keeps complex controls inactive in easy mode and with old workers",()=>{
    const masks=ready();masks.setAlphaAffine("rotation",27);masks.alphaReady=true;masks.appendStroke(stroke);
    const before=JSON.stringify(masks.selected);state.workspace.mode="creative";
    expect(masks.canAffineAlpha).toBe(false);masks.setAlphaAffine("scale",2);masks.resetAlphaAffine();expect(JSON.stringify(masks.selected)).toBe(before);
    state.workspace.mode="studio";state.workspace.capabilities.tools=state.workspace.capabilities.tools.filter((t:any)=>t.toolId!=="MASK_AFFINE");
    expect(masks.canTransformAlpha).toBe(false);expect(masks.canRefineAlpha).toBe(false);
    masks.moveAlphaTo("offsetX",.2);masks.undoStroke();masks.resetAlpha();masks.setAlphaAffine("rotation",0);expect(JSON.stringify(masks.selected)).toBe(before);
  });
});


describe("fine alpha repairs", () => {
  function setup(ready = true) {
    state.editor.active.photo = {width: 4024, height: 6024, orientation: 1};
    state.workspace.capabilities = {tools: ["MASK_REFINE", "MASK_TRANSFORM", "MASK_AFFINE", ...(ready ? ["MASK_FINE_REFINE"] : [])].map(toolId => ({toolId, availability: "READY"}))};
    const masks = useMasks(); masks.addSubject(); masks.alphaReady = true; return masks;
  }
  it("steps to adjacent integral pixels, clamps, and never creates history", () => {
    const masks = setup(), draft = clone(state.editor.active.draft);
    state.editor.update.mockClear(); masks.setBrushRadiusPixels(2.6);
    masks.stepBrushRadiusPixels(1); expect(masks.brushRadiusPixels).toBeCloseTo(3);
    masks.stepBrushRadiusPixels(10); expect(masks.brushRadiusPixels).toBeCloseTo(13);
    masks.stepBrushRadiusPixels(-10); expect(masks.brushRadiusPixels).toBeCloseTo(3);
    masks.stepBrushRadiusPixels(-10); expect(masks.brushRadiusPixels).toBeCloseTo(1);
    masks.setBrushRadiusPixels(2011); masks.stepBrushRadiusPixels(10);
    expect(masks.brushRadiusPixels).toBe(2012);
    expect(state.editor.update).not.toHaveBeenCalled(); expect(state.editor.active.draft).toEqual(draft);
  });
  it("does not step on legacy services or while creative mode is active", () => {
    const masks = setup(false), old = masks.brush.radius;
    masks.stepBrushRadiusPixels(-1); expect(masks.brush.radius).toBe(old);
    state.workspace.mode = "creative";
    state.workspace.capabilities.tools.push({toolId:"MASK_FINE_REFINE",availability:"READY"});
    masks.stepBrushRadiusPixels(10); expect(masks.brush.radius).toBe(old);
  });
  it("sets one original pixel without changing draft or history until a stroke is committed", () => {
    const masks = setup(), before = clone(state.editor.active.draft);
    state.editor.update.mockClear(); masks.setBrushRadiusPixels(1);
    expect(masks.brush.radius).toBeCloseTo(1 / 4024, 14); expect(masks.brushRadiusPixels).toBeCloseTo(1,14);
    expect(state.editor.update).not.toHaveBeenCalled(); expect(state.editor.active.draft).toEqual(before);
    expect(masks.canStartStroke).toBe(true);
    masks.appendStroke({mode:"ERASE",radius:masks.brush.radius,hardness:1,opacity:1,points:[[.5,.5]]});
    expect((masks.selected!.mask as AlphaMask).strokes![0]!.radius).toBe(1 / 4024);
    expect(state.editor.update).toHaveBeenCalledTimes(1);
    expect(maskError(masks.selected!.mask)).toBe("");
  });
  it("preserves saved fine strokes across mode and normal brush switches", () => {
    const masks = setup(); masks.setBrushRadiusPixels(1);
    masks.appendStroke({mode:"ADD",radius:masks.brush.radius,hardness:1,opacity:1,points:[[.4,.5]]});
    const before = clone(masks.selected!), id = masks.selectedId;
    state.workspace.mode = "creative";
    expect(masks.canFineRefineAlpha).toBe(false); expect(masks.brush.radius).toBe(.002);
    expect(masks.selected).toEqual(before);
    state.workspace.mode = "studio"; masks.setBrushRadiusPixels(1); masks.add("BRUSH");
    expect(masks.brush.radius).toBe(.002); expect(masks.layers.find(l=>l.id===id)).toEqual(before);
  });
  it("rejects fine strokes through the store even when old service UI is bypassed", () => {
    const masks = setup(false), before = clone(masks.selected);
    masks.setBrushRadiusPixels(1); expect(masks.message).toContain("不支持");
    masks.appendStroke({mode:"ERASE",radius:1/4024,hardness:1,opacity:1,points:[[.5,.5]]});
    expect(masks.selected).toEqual(before); expect(masks.message).toContain("不支持");
    masks.brush.radius=1/4024; expect(masks.canStartStroke).toBe(false);
  });
  it("maps a one-pixel stroke through inverse affine scale and keeps its size on replay", () => {
    const masks = setup(); masks.setAlphaAffine("scale",4); masks.setAlphaAffine("rotation",37);
    masks.setBrushRadiusPixels(1);
    const stroke:BrushStroke={mode:"ADD",radius:1/4024,hardness:1,opacity:1,points:[[.51,.48]]};
    masks.appendStroke(stroke,4024/6024);
    const m=masks.selected!.mask as AlphaMask;
    expect(m.strokes![0]!.radius).toBeCloseTo(1/4024/4,14); expect(maskError(m)).toBe("");
  });
  it("clamps only the next stroke when the original dimensions or capability change", () => {
    const masks=setup();masks.setBrushRadiusPixels(1);
    const before=clone(state.editor.active.draft);
    state.editor.active.photo={width:500,height:800,orientation:6};
    expect(masks.brushRadiusPixels).toBe(1);expect(state.editor.active.draft).toEqual(before);
    state.workspace.capabilities.tools=[];expect(masks.brush.radius).toBeGreaterThanOrEqual(.002);
  });
  it.each([0,-1,NaN,Infinity,3000])("rejects invalid pixel radius %s without changing the next stroke", value=>{
    const masks=setup(), before=masks.brush.radius;masks.setBrushRadiusPixels(value);expect(masks.brush.radius).toBe(before);
  });
  it("allows small ALPHA radii but retains the ordinary BRUSH contract",()=>{
    const s={mode:"ADD",radius:.00001,hardness:1,opacity:1,points:[[.5,.5]]};
    expect(maskError(alpha({version:2,strokes:[s as BrushStroke]}))).toBe("");
    expect(maskError({kind:"BRUSH",version:1,inverted:false,strokes:[s]})).not.toBe("");
    expect(maskError(alpha({version:2,strokes:[{...s,radius:.000009} as BrushStroke]}))).not.toBe("");
  });
});
