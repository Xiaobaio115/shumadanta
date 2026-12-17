import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compileScript, parse } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/client";
import * as editorStore from "../src/stores/editor";
import * as workspaceStore from "../src/stores/workspace";
import * as viewStore from "../src/stores/canvas-view";
import * as masksStore from "../src/stores/masks";
import * as objectSelectionStore from "../src/stores/object-selection";
import * as repairStore from "../src/stores/easy-repair";
import * as overlaysStore from "../src/stores/overlays";
import * as faceStore from "../src/stores/face-detection";
import * as parametricStore from "../src/stores/parametric-geometry";
import * as reshapeStore from "../src/stores/reshape";
import * as recipe from "../src/domain/recipe";
import * as repairDomain from "../src/domain/easy-repair";
import * as inspection from "../src/domain/alpha-inspection";
import * as alpha from "../src/domain/alpha-transform";
import * as masksDomain from "../src/domain/masks";
import * as overlay from "../src/domain/overlay-transform";
import * as reshape from "../src/domain/reshape";
import * as coverage from "../src/domain/brush-coverage";
import * as focusDomain from "../src/domain/mask-focus";
import * as brush from "../src/domain/brush";
import * as brushPath from "../src/domain/brush-path";
import * as validation from "../src/domain/mask-validation";
import * as keyboard from "../src/domain/keyboard-navigation";
import * as density from "../src/composables/useDisplayDensity";
import * as protection from "../src/domain/face-protection";
import { photoFixture } from "./r7.fixture";

// Compile the actual SFCs, including their render/event bindings, and use real
// Pinia stores. Only unrelated visual overlays, icons and the footer are stubbed.
const modules: Record<string, unknown> = {
  vue,
  "../stores/editor": editorStore,
  "../stores/workspace": workspaceStore,
  "../stores/canvas-view": viewStore,
  "../stores/masks": masksStore,
  "../stores/object-selection": objectSelectionStore,
  "../stores/easy-repair": repairStore,
  "../stores/overlays": overlaysStore,
  "../stores/face-detection": faceStore,
  "../stores/parametric-geometry": parametricStore,
  "../stores/reshape": reshapeStore,
  "../domain/recipe": recipe,
  "../domain/easy-repair": repairDomain,
  "../domain/alpha-inspection": inspection,
  "../domain/alpha-transform": alpha,
  "../domain/masks": masksDomain,
  "../domain/overlay-transform": overlay,
  "../domain/reshape": reshape,
  "../domain/brush-coverage": coverage,
  "../domain/mask-focus": focusDomain, "../domain/brush": brush,
  "../domain/brush-path": brushPath,
  "../domain/mask-validation": validation,
  "../domain/keyboard-navigation": keyboard,
  "../domain/face-protection": protection,
  "../composables/useDisplayDensity": density,
};
for (const name of ["Icon", "DraftActions", "OverlayTransform", "FaceCandidateOverlay",
  "PolygonSelectionOverlay", "ObjectHintOverlay", "ReshapeOverlay", "ParametricOverlay", "BrushOverlay", "AlphaMaskOverlay"])
  modules[`./${name}.vue`] = { default: { render: () => null } };
function compile(name: string): vue.Component {
  const source = readFileSync(fileURLToPath(new URL(`../src/components/${name}.vue`, import.meta.url)), "utf8");
  const script = compileScript(parse(source).descriptor, {
    id: `r43-focus-${name}`, inlineTemplate: true,
    templateOptions: { compilerOptions: { hoistStatic: false } },
  });
  const code = ts.transpileModule(script.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const output = { exports: {} as { default: vue.Component } };
  new Function("require", "module", "exports", code)((id: string) => {
    if (!(id in modules)) throw new Error(`Unexpected dependency: ${id}`);
    return modules[id];
  }, output, output.exports);
  return output.exports.default;
}
modules["./MaskOverlay.vue"] = { default: compile("MaskOverlay") };
modules["./PolygonHoleTools.vue"] = { default: compile("PolygonHoleTools") };
const PhotoCanvas = compile("PhotoCanvas"), EasyRepair = compile("EasyRepair");
type Handler = (event: any) => void;
const windowEvents = new Map<string, Set<Handler>>(), documentEvents = new Map<string, Set<Handler>>();
let activeElement: MemoryNode | null = null;
const focusEvents: { target: MemoryNode; relatedTarget: MemoryNode | null }[] = [];
class MemoryNode {
  children: MemoryNode[] = [];
  parent: MemoryNode | null = null;
  props: Record<string, any> = {};
  text = "";
  captures = new Set<number>();
  naturalWidth = 600;
  naturalHeight = 400;
  constructor(public type: string) { vue.markRaw(this); }
  get dataset(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.props).filter(([key]) => key.startsWith("data-"))
      .map(([key, value]) => [key.slice(5).replace(/-([a-z])/g, (_match, c: string) => c.toUpperCase()), String(value)]));
  }
  get options() { return this.children.filter(node => node.type === "option"); }
  get value() { return this.props.value; }
  addEventListener(_name: string, _handler: Handler) {}
  removeEventListener(_name: string, _handler: Handler) {}
  get src() { return new URL(this.props.src ?? "", "http://localhost/").href; }
  get currentSrc() { return this.src; }
  getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, width: 600, height: 400 }; }
  contains(node: MemoryNode | null): boolean { return node === this || this.children.some(child => child.contains(node)); }
  closest(selectors: string): MemoryNode | null {
    const matches = selectors.split(",").some(raw => {
      const selector = raw.trim();
      if (selector.startsWith(".")) return String(this.props.class ?? "").split(/\s+/).includes(selector.slice(1));
      const attribute = /^\[([^\]=]+)(?:="([^"]*)")?\]$/.exec(selector);
      if (attribute) return attribute[1]! in this.props && (attribute[2] === undefined || String(this.props[attribute[1]!]) === attribute[2]);
      return selector === this.type;
    });
    return matches ? this : this.parent?.closest(selectors) ?? null;
  }
  focus(_options?: { preventScroll?: boolean }) { focus(this); }
  setPointerCapture(id: number) { this.captures.add(id); }
  hasPointerCapture(id: number) { return this.captures.has(id); }
  releasePointerCapture(id: number) {
    this.captures.delete(id);
    this.props.onLostpointercapture?.({ target: this, pointerId: id });
  }
}
function bubble(target: MemoryNode, prop: string, event: any) {
  for (let node: MemoryNode | null = target; node; node = node.parent) {
    event.currentTarget = node;
    node.props[prop]?.(event);
    if (event.stopped) break;
  }
}
function focus(next: MemoryNode | null) {
  if (activeElement === next) return;
  const previous = activeElement;
  activeElement = next;
  if (previous) {
    const event = { target: previous, relatedTarget: next };
    focusEvents.push(event);
    // Browser focus() synchronously bubbles focusout before pointerDown returns.
    bubble(previous, "onFocusout", event);
  }
}
const renderer = vue.createRenderer<MemoryNode, MemoryNode>({
  createElement: type => new MemoryNode(type),
  createText: text => Object.assign(new MemoryNode("text"), { text }),
  createComment: () => new MemoryNode("comment"),
  setText: (node, text) => { node.text = text; },
  setElementText: (node, text) => { node.text = text; node.children = []; },
  patchProp: (node, key, _old, value) => { node.props[key] = value; },
  insert: (node, parent, anchor) => {
    if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index < 0) parent.children.push(node); else parent.children.splice(index, 0, node);
  },
  remove: node => {
    if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = null;
  },
  parentNode: node => node.parent,
  nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
});
function events(map: Map<string, Set<Handler>>) {
  return {
    addEventListener(name: string, handler: Handler) {
      if (!map.has(name)) map.set(name, new Set());
      map.get(name)!.add(handler);
    },
    removeEventListener(name: string, handler: Handler) { map.get(name)?.delete(handler); },
  };
}
function dispatch(map: Map<string, Set<Handler>>, name: string, event: any = {}) {
  for (const handler of map.get(name) ?? []) handler(event);
}
let pinia: ReturnType<typeof createPinia>, app: vue.App | undefined, root: MemoryNode;
function all(node = root): MemoryNode[] { return [node, ...node.children.flatMap(child => all(child))]; }
function find(testId: string) { return all().find(node => node.props["data-testid"] === testId)!; }
function stage() { return all().find(node => node.props["data-workspace-region"] === "canvas")!; }
function sourceHandle() { return find("repair-source"); }
function moveHandle() { return all().find(node => node.type === "button" && node.dataset.maskHandle === "move")!; }
function image() { return find("mask-image-frame"); }
function snapshot() { return recipe.clone(editorStore.useEditor().active!.draft); }
function pointer(type: "down" | "move" | "up", target: MemoryNode, x: number, y: number, id = 7) {
  const event = { target, clientX: x, clientY: y, pointerId: id, button: 0,
    preventDefault: vi.fn(), stopPropagation: vi.fn() };
  stage().props[`onPointer${type}`](event);
  return event;
}
function key(keyName: string, overrides: Record<string, unknown> = {}) {
  const event = {
    target: activeElement ?? stage(), key: keyName, code: keyName === " " ? "Space" : keyName,
    altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false,
    repeat: false, defaultPrevented: false, stopped: false,
    preventDefault: vi.fn(function (this: { defaultPrevented: boolean }) { this.defaultPrevented = true; }),
    stopPropagation: vi.fn(function (this: { stopped: boolean }) { this.stopped = true; }),
    ...overrides,
  };
  bubble(event.target, "onKeydown", event);
  if (!event.stopped) dispatch(windowEvents, "keydown", event);
  return event;
}
function releaseSpace() { dispatch(windowEvents, "keyup", { code: "Space" }); }
function panning() { return String(stage().props.class).split(/\s+/).includes("panning"); }
async function drawRange() {
  repairStore.useEasyRepair().start(); await vue.nextTick(); 
  const img = all().find(node => node.type === "img" && node.props["data-photo-id"])!;
  img.props.onLoad({ target: img }); await vue.nextTick(); 
  pointer("down", image(), 270, 180); pointer("move", image(), 330, 220); pointer("up", image(), 330, 220); 
  await vue.nextTick();
  expect(activeElement === stage()).toBe(true);
  expect(repairStore.useEasyRepair().hasSource).toBe(false);
  expect(masksStore.useMasks().sampling).toBe(true);
  expect(find("repair-result").props.disabled).toBe(true);
}
async function sampled() {
  repairStore.useEasyRepair().setSource({ x: .7, y: .5 }); await vue.nextTick(); stage().focus();
}
beforeEach(async () => {
  vi.useFakeTimers(); windowEvents.clear(); documentEvents.clear(); focusEvents.length = 0; activeElement = null;
  pinia = createPinia(); setActivePinia(pinia);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  vi.stubGlobal("window", { ...events(windowEvents), location: { href: "http://localhost/" },
    devicePixelRatio: 1, matchMedia: () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
  vi.stubGlobal("document", { ...events(documentEvents), get activeElement() { return activeElement; } });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const photo = photoFixture();
  vi.spyOn(api, "photo").mockResolvedValue(photo);
  vi.spyOn(api, "revisions").mockResolvedValue({ items: [recipe.clone(photo.currentRevision!)] });
  vi.spyOn(recipe, "recipeHash").mockImplementation(async value => JSON.stringify(value));
  vi.spyOn(api, "preview").mockResolvedValue({ jobId: "preview", revisionId: "r0", renderKey: "preview", previewQuality: "EXACT" });
  vi.spyOn(api, "draft").mockResolvedValue({ jobId: "draft", revisionId: "r0", renderKey: "draft", previewQuality: "EXACT" });
  const ws = workspaceStore.useWorkspace(); ws.projectId = "project"; ws.setMode("creative");
  const editor = editorStore.useEditor(); await editor.open("p1");
  editor.active!.originalUrl = "/original.png";
  root = new MemoryNode("root");
  app = renderer.createApp({ render: () => vue.h("main", [vue.h(PhotoCanvas, { focus: false }), vue.h(EasyRepair)]) });
  app.use(pinia); app.mount(root); await vue.nextTick(); await drawRange(); 
});
afterEach(() => {
  app?.unmount(); app = undefined; disposePinia(pinia);
  vi.clearAllTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

describe("R43 canvas internal focus pointer ownership", () => {
  it("samples the clicked pixel inside the 28px source handle after drawing, enabling the actual result button", async () => {
    const repair = repairStore.useEasyRepair(), editor = editorStore.useEditor();
    const before = snapshot(), update = vi.spyOn(editor, "update"), handle = sourceHandle();
    const center = repairDomain.repairSource(repair.selected!);
    const x = center.x * 600 + 8, y = center.y * 400 + 3;
    expect(Math.hypot(x - center.x * 600, y - center.y * 400)).toBeLessThan(14);
    pointer("down", handle.children[0]!, x, y);
    expect(focusEvents.at(-1)?.target === stage()).toBe(true); expect(focusEvents.at(-1)?.relatedTarget === handle).toBe(true);
    expect(activeElement === handle).toBe(true); expect(snapshot()).toEqual(before);
    pointer("up", handle, x, y); await vue.nextTick();
    expect(repair.hasSource).toBe(true);
    expect(find("repair-result").props.disabled).toBe(false);
    expect(repairDomain.repairSource(repair.selected!).x).toBeCloseTo(x / 600, 12);
    expect(repairDomain.repairSource(repair.selected!).y).toBeCloseTo(y / 400, 12);
    expect(update).toHaveBeenCalledTimes(1); expect(stage().captures.size).toBe(0);
    pointer("up", handle, x, y); expect(update).toHaveBeenCalledTimes(1);
    const after = snapshot(); editor.undoDraft(); expect(snapshot()).toEqual(before);
    editor.redoDraft(); expect(snapshot()).toEqual(after);
  });
  it("keeps a source drag captured across stage-to-handle focus and preserves its grab offset", async () => {
    await sampled(); const repair = repairStore.useEasyRepair(), before = snapshot();
    const handle = sourceHandle(), start = repairDomain.repairSource(repair.selected!);
    pointer("down", handle, 428, 203); pointer("move", handle, 458, 223);
    expect(snapshot()).toEqual(before);
    pointer("up", handle, 458, 223); await vue.nextTick();
    expect(repairDomain.repairSource(repair.selected!).x).toBeCloseTo(start.x + 30 / 600, 12);
    expect(repairDomain.repairSource(repair.selected!).y).toBeCloseTo(start.y + 20 / 400, 12);
    expect(stage().captures.size).toBe(0);
  });
  it("keeps the real mask handle drag through internal focus, without moving an existing source", async () => {
    await sampled(); const repair = repairStore.useEasyRepair(), before = snapshot();
    const start = recipe.clone(repair.selected!.mask), source = repairDomain.repairSource(repair.selected!);
    const handle = moveHandle();
    pointer("down", handle, 300, 200); pointer("move", handle, 330, 220);
    expect(activeElement === handle).toBe(true); expect(snapshot()).toEqual(before);
    pointer("up", handle, 330, 220); await vue.nextTick();
    expect(repair.selected!.mask.x1).toBeCloseTo(start.x1 + .05, 12);
    expect(repair.selected!.mask.y1).toBeCloseTo(start.y1 + .05, 12);
    expect(repairDomain.repairSource(repair.selected!)).toEqual(source);
    expect(stage().captures.size).toBe(0);
  });
  it("retains one active pointer across child-to-child and child-to-stage focus", async () => {
    const handle = sourceHandle(); pointer("down", handle, 308, 203);
    expect(stage().hasPointerCapture(7)).toBe(true);
    moveHandle().focus(); stage().focus();
    pointer("down", image(), 500, 350, 8); pointer("up", image(), 500, 350, 8);
    expect(repairStore.useEasyRepair().hasSource).toBe(false);
    expect(stage().hasPointerCapture(7)).toBe(true);
    pointer("up", handle, 308, 203); await vue.nextTick();
    expect(repairDomain.repairSource(repairStore.useEasyRepair().selected!).x).toBeCloseTo(308 / 600, 12);
    expect(stage().captures.size).toBe(0);
  });
  it.each(["outside", "detached-toolbar", "null", "blur", "visibility", "pointercancel", "lostpointercapture", "Escape"])(
    "cancels a captured internal gesture on %s and accepts a fresh gesture", async cause => {
      // Prefocus the handle so the old focusOut bug cannot mask cleanup failures.
      const handle = sourceHandle(); handle.focus(); const before = snapshot();
      pointer("down", handle, 308, 203); pointer("move", handle, 338, 223);
      expect(stage().hasPointerCapture(7)).toBe(true);
      if (cause === "outside") find("repair-result").parent!.focus();
      if (cause === "detached-toolbar") find("repair-canvas-draw").focus();
      if (cause === "null") focus(null);
      if (cause === "blur") dispatch(windowEvents, "blur");
      if (cause === "visibility") dispatch(documentEvents, "visibilitychange");
      if (cause === "pointercancel") stage().props.onPointercancel({ pointerId: 7 });
      if (cause === "lostpointercapture") stage().releasePointerCapture(7);
      if (cause === "Escape") expect(key("Escape").preventDefault).toHaveBeenCalledOnce();
      expect(stage().captures.size).toBe(0);
      pointer("up", handle, 338, 223); await vue.nextTick();
      expect(snapshot()).toEqual(before); expect(repairStore.useEasyRepair().hasSource).toBe(false);
      handle.focus(); pointer("down", handle, 310, 204, 8); pointer("up", handle, 310, 204, 8);
      await vue.nextTick(); expect(repairStore.useEasyRepair().hasSource).toBe(true);
    });
  it("releases capture and removes global listeners on unmount", () => {
    const handle = sourceHandle(); handle.focus(); pointer("down", handle, 308, 203);
    const canvas = stage(), before = snapshot(); expect(canvas.hasPointerCapture(7)).toBe(true);
    app!.unmount(); app = undefined;
    expect(canvas.captures.size).toBe(0); expect(snapshot()).toEqual(before);
    expect([...windowEvents.values(), ...documentEvents.values()].every(set => set.size === 0)).toBe(true);
  });
});

describe("R43 canvas keyboard focus boundaries", () => {
  it.each(["repair-canvas-draw", "repair-canvas-sample", "repair-source"])(
    "releases held Space on internal focus to %s, and ignores repeats after returning", async id => {
      const before = snapshot(); stage().focus(); key(" "); await vue.nextTick(); expect(panning()).toBe(true);
      const control = find(id); control.focus(); await vue.nextTick(); expect(panning()).toBe(false);
      const style = { ...image().props.style };
      for (const name of [" ", "Enter", "+", "-", "0"])
        expect(key(name).preventDefault).not.toHaveBeenCalled();
      await vue.nextTick(); expect(image().props.style).toEqual(style); expect(snapshot()).toEqual(before);
      stage().focus(); key(" ", { repeat: true }); await vue.nextTick(); expect(panning()).toBe(false);
      releaseSpace(); key(" "); await vue.nextTick(); expect(panning()).toBe(true);
      releaseSpace(); await vue.nextTick(); expect(panning()).toBe(false);
    });
  it("keeps child button arrows native while retaining repair and mask handle nudges", async () => {
    await sampled(); const repair = repairStore.useEasyRepair(), before = snapshot();
    find("repair-canvas-draw").focus();
    for (const name of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"])
      expect(key(name).preventDefault).not.toHaveBeenCalled();
    expect(snapshot()).toEqual(before);
    const source = repairDomain.repairSource(repair.selected!);
    sourceHandle().focus(); key("ArrowRight"); key("ArrowDown", { shiftKey: true }); await vue.nextTick();
    expect(repairDomain.repairSource(repair.selected!).x).toBeCloseTo(source.x + 1 / 2400, 12);
    expect(repairDomain.repairSource(repair.selected!).y).toBeCloseTo(source.y + 10 / 1600, 12);
    const mask = recipe.clone(repair.selected!.mask), movedSource = repairDomain.repairSource(repair.selected!);
    moveHandle().focus(); key("ArrowRight", { shiftKey: true }); await vue.nextTick();
    expect(repair.selected!.mask.x1).toBeCloseTo(mask.x1 + .01, 12);
    expect(repairDomain.repairSource(repair.selected!)).toEqual(movedSource);
  });
  it.each(["outside", "null", "blur", "visibility"])("clears held Space on %s and requires a fresh press", async cause => {
    const before = snapshot(); stage().focus(); key(" "); await vue.nextTick(); expect(panning()).toBe(true);
    if (cause === "outside") find("repair-sample").focus();
    if (cause === "null") focus(null);
    if (cause === "blur") dispatch(windowEvents, "blur");
    if (cause === "visibility") dispatch(documentEvents, "visibilitychange");
    await vue.nextTick(); expect(panning()).toBe(false);
    stage().focus(); key(" ", { repeat: true }); await vue.nextTick(); expect(panning()).toBe(false);
    releaseSpace(); key(" "); await vue.nextTick(); expect(panning()).toBe(true);
    releaseSpace(); expect(snapshot()).toEqual(before);
  });
  it("still pans with Space on the stage without changing the draft", async () => {
    const before = snapshot(), original = image().props.style.transform;
    stage().focus(); key(" "); pointer("down", image(), 100, 100);
    pointer("move", image(), 131, 119); pointer("up", image(), 131, 119); await vue.nextTick();
    expect(image().props.style.transform).not.toBe(original);
    expect(image().props.style.transform).toContain("31px"); expect(image().props.style.transform).toContain("19px");
    releaseSpace(); await vue.nextTick(); expect(panning()).toBe(false); expect(snapshot()).toEqual(before);
  });
});


describe("R54 canvas polygon hole controls", () => {
  async function setupHoles(inverted=false) {
    workspaceStore.useWorkspace().setMode("studio");
    editorStore.useEditor().update(r=>{r.source={photoId:"p1",originalSha256:"a".repeat(64),orientation:1};r.localAdjustments=[{id:"hole-layer",kind:"LOCAL_EXPOSURE",version:1,enabled:true,exposureEv:.5,
      mask:{kind:"POLYGON",version:2,feather:.02,inverted,points:[[.1,.1],[.9,.1],[.9,.9],[.1,.9]],
        holes:[[[.2,.2],[.35,.2],[.35,.35],[.2,.35]],[[.6,.6],[.75,.6],[.75,.75],[.6,.75]]]}}];});
    masksStore.useMasks().select("hole-layer"); await vue.nextTick();
  }
  async function choose(index:string) {find("polygon-hole-picker").props.onChange({target:{value:index}}); await vue.nextTick();}
  it("only applies after explicit choice and resets the picker after fill, undo and redo", async()=>{
    await setupHoles(); const before=snapshot(), update=vi.spyOn(editorStore.useEditor(),"update");
    expect(find("polygon-hole-fill").props.disabled).toBe(true); await choose("1");
    expect(find("polygon-hole-picker").props.value).toBe(1); expect(snapshot()).toEqual(before); expect(update).not.toHaveBeenCalled();
    find("polygon-hole-fill").props.onClick(); await vue.nextTick(); const after=snapshot();
    expect((after.localAdjustments[0]!.mask as any).holes).toEqual((before.localAdjustments[0]!.mask as any).holes.slice(0,1));
    expect(update).toHaveBeenCalledTimes(1); expect(find("polygon-hole-picker").props.value).toBe(""); expect(find("polygon-hole-fill").props.disabled).toBe(true);
    await choose("0"); editorStore.useEditor().undoDraft(); await vue.nextTick(); expect(snapshot()).toEqual(before); expect(find("polygon-hole-picker").props.value).toBe("");
    await choose("1"); editorStore.useEditor().redoDraft(); await vue.nextTick(); expect(snapshot()).toEqual(after); expect(find("polygon-hole-picker").props.value).toBe("");
  });
  it("shares the draft but hides professional hole controls in easy mode", async()=>{
    await setupHoles(); await choose("0"); const before=snapshot();
    workspaceStore.useWorkspace().setMode("creative"); await vue.nextTick(); masksStore.useMasks().locate(); await vue.nextTick();
    expect(find("polygon-hole-tools")).toBeUndefined(); expect(snapshot()).toEqual(before);
    workspaceStore.useWorkspace().setMode("studio"); masksStore.useMasks().locate(); await vue.nextTick();
    expect(find("polygon-hole-picker").props.value).toBe("");
  });
  it("describes the opposite fill effect for an inverted mask", async()=>{
    await setupHoles(true); await choose("0");
    expect(find("polygon-hole-fill").text).toBe("移除此内轮廓");
    expect(all().find(n=>n.props.class==="polygon-hole-help")!.text).toContain("不再受蒙版影响");
  });
  it("rejects invalid and disabled selections and clears inspection during object marking", async()=>{
    await setupHoles(); await choose("99"); expect(find("polygon-hole-fill").props.disabled).toBe(true);
    await choose("0"); const before=snapshot(); workspaceStore.useWorkspace().capabilities={worker:{},tools:["OBJECT_REFINE","OBJECT_REFINE_HINTS"].map(toolId=>({toolId,availability:"READY",implementationState:"IMPLEMENTED",reason:""}))}; objectSelectionStore.useObjectSelection().hintTool="foreground"; await vue.nextTick();
    expect(find("polygon-hole-picker").props.disabled).toBe(true); expect(find("polygon-hole-picker").props.value).toBe("");
    await choose("1"); find("polygon-hole-fill").props.onClick(); await vue.nextTick(); expect(snapshot()).toEqual(before);
    expect(find("polygon-hole-picker").props.value).toBe("");
  });
});
