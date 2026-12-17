import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse, compileScript } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import * as localEdge from "../src/domain/local-edge";
import * as selection from "../src/domain/smart-selection";
import * as polygon from "../src/domain/polygon-geometry";
import type { PolygonMask } from "../src/api/types";
import * as maskValidation from "../src/domain/mask-validation";
import * as keyboard from "../src/domain/keyboard-navigation";
import * as polygonKeyboard from "../src/domain/polygon-keyboard";
import * as transform from "../src/domain/overlay-transform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const script = compileScript(parse(readFileSync(fileURLToPath(new URL("../src/components/PolygonSelectionOverlay.vue", import.meta.url)), "utf8")).descriptor,
  { id: "lasso-keyboard", inlineTemplate: true, templateOptions: { compilerOptions: { hoistStatic: false } } });
const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const modules: Record<string, unknown> = { vue, "../domain/smart-selection": selection, "../domain/local-edge": localEdge,
  "../domain/polygon-geometry": polygon, "../domain/mask-validation": maskValidation,
  "../domain/keyboard-navigation": keyboard, "../domain/polygon-keyboard": polygonKeyboard, "../domain/overlay-transform": transform };
const component = { exports: {} as { default: vue.Component } };
new Function("require", "module", "exports", code)((name: string) => {
  if (!(name in modules)) throw new Error("Unexpected import: " + name); return modules[name];
}, component, component.exports);
class MemoryNode {
  children: MemoryNode[] = []; parent: MemoryNode | null = null; props: Record<string, any> = {}; text = "";
  captures = new Set<number>(); focus = vi.fn();
  constructor(public type: string) { vue.markRaw(this); }
  contains(node: MemoryNode): boolean { return node === this || this.children.some(c => c.contains(node)); }
  closest(selector: string): MemoryNode | null {
    if (selector === ".canvas-stage") return this.type === "stage" ? this : this.parent?.closest(selector) ?? null;
    if (["input", "textarea", "select", "dialog", "editable", "textbox"].includes(this.type)) return this;
    return this.parent?.closest(selector) ?? null;
  }
  getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width: 600, height: 400 });
  setPointerCapture(id: number) { this.captures.add(id); }
  hasPointerCapture(id: number) { return this.captures.has(id); }
  releasePointerCapture(id: number) { this.captures.delete(id); }
}
const renderer = vue.createRenderer<MemoryNode, MemoryNode>({
  createElement: type => new MemoryNode(type), createText: text => Object.assign(new MemoryNode("text"), { text }),
  createComment: () => new MemoryNode("comment"), setText: (n, text) => { n.text = text; }, setElementText: (n, text) => { n.text = text; },
  patchProp: (n, key, _old, value) => { n.props[key] = value; },
  insert: (node, parent, anchor) => { node.parent = parent; const at = anchor ? parent.children.indexOf(anchor) : -1;
    if (at < 0) parent.children.push(node); else parent.children.splice(at, 0, node); },
  remove: node => { if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1); },
  parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
});
const handlers = new Map<string, (event: any) => void>(), added = vi.fn(), removed = vi.fn();
const commit = vi.fn(), cancel = vi.fn(), update = vi.fn(); let app: vue.App | undefined, root: MemoryNode;
function all(n = root): MemoryNode[] { return [n, ...n.children.flatMap(c => all(c))]; }
function svg() { return all().find(n => n.type === "svg")!; }
function child(type: string, parent = root) { const node = new MemoryNode(type); node.parent = parent; parent.children.push(node); return node; }
function key(overrides: Record<string, unknown> = {}) {
  const event = { target: root, key: "Enter", code: "Enter", altKey: false, ctrlKey: false, metaKey: false,
    isComposing: false, repeat: false, defaultPrevented: false, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), ...overrides };
  handlers.get("keydown")!(event); return event;
}
function point(x: number, y: number) {
  const event = { clientX: x, clientY: y, pointerId: 7, button: 0, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  svg().props.onPointerdown(event); svg().props.onPointerup(event);
}
beforeEach(async () => {
  vi.clearAllMocks(); handlers.clear(); root = new MemoryNode("stage");
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("window", { innerWidth: 1200, innerHeight: 800,
    addEventListener: (name: string, fn: (event: any) => void, capture?: boolean) => { added(name, fn, capture); handlers.set(name, fn); },
    removeEventListener: (name: string, fn: (event: any) => void, capture?: boolean) => { removed(name, fn, capture); handlers.delete(name); } });
  app = renderer.createApp({ setup: () => () => vue.h(component.exports.default, {
    mask: null, imageUrl: "", drawing: true, tolerance: 0, onCommit: commit, onCancel: cancel,
  }) }); app.mount(root);
  point(120, 80); point(420, 80); point(300, 280); await vue.nextTick();
});
afterEach(() => { app?.unmount(); app = undefined; vi.unstubAllGlobals(); });
describe("lasso keyboard ownership", () => {
  it.each(["altKey", "ctrlKey", "metaKey", "isComposing", "repeat", "defaultPrevented"])("ignores %s without losing the pending contour", flag => {
    for (const name of ["Enter", "Escape"]) expect(key({ key: name, code: name, [flag]: true }).preventDefault).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled();
    key(); expect(commit).toHaveBeenCalledExactlyOnceWith([[.2, .2], [.7, .2], [.5, .7]]);
  });
  it.each(["input", "textarea", "select", "dialog", "editable", "textbox"])("leaves keys in %s to the focused control", type => {
    const target = child("span", child(type)); key({ target }); key({ target, key: "Escape" });
    expect(commit).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled(); key(); expect(commit).toHaveBeenCalledOnce();
  });
  it("leaves Enter and Space on an action button untouched", () => {
    const target = child("button"); expect(key({ target }).preventDefault).not.toHaveBeenCalled();
    expect(key({ target, key: " ", code: "Space" }).preventDefault).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled(); key(); expect(commit).toHaveBeenCalledOnce();
  });
  it("ignores keys outside its canvas", () => {
    const target = new MemoryNode("other-canvas"); key({ target }); key({ target, key: "Escape" });
    expect(commit).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled();
  });
  it("closes exactly once from the canvas and cancels from a canvas action", () => {
    key(); key(); expect(commit).toHaveBeenCalledOnce(); key({ target: child("button"), key: "Escape" }); expect(cancel).toHaveBeenCalledOnce();
  });
  it("registers and removes the same bubbling listener", () => {
    const entry = added.mock.calls.find(c => c[0] === "keydown")!; expect(entry[2]).toBeUndefined();
    app!.unmount(); app = undefined;
    expect(removed).toHaveBeenCalledWith("keydown", entry[1], undefined); expect(handlers.size).toBe(0);
  });
});

function pointer(x: number, y: number) {
  return { clientX: x * 600, clientY: y * 400, pointerId: 7, button: 0, preventDefault: vi.fn(), stopPropagation: vi.fn() };
}
function holedMask(): PolygonMask {
  return { kind: "POLYGON", version: 2, inverted: false, feather: .02,
    points: [[.1,.1],[.9,.1],[.9,.9],[.1,.9]],
    holes: [[[.4,.4],[.6,.4],[.6,.6],[.4,.6]]] };
}
async function mountMask(mask: PolygonMask, extras: Record<string, unknown> = {}) {
  app?.unmount(); root = new MemoryNode("stage"); commit.mockClear(); cancel.mockClear(); update.mockClear();
  app = renderer.createApp({ setup: () => () => vue.h(component.exports.default, {
    mask, imageUrl: "", drawing: false, tolerance: 0, onCommit: commit, onCancel: cancel, onUpdate: update, ...extras,
  }) });
  app.mount(root); await vue.nextTick();
}
function fill() { return all().find(n => n.type === "path" && n.props.class?.includes("polygon-fill"))!; }
function handle(attribute: string, value: unknown) { return all().find(n => n.props[attribute] === value)!; }
function drag(node: MemoryNode, from: [number, number], to: [number, number]) {
  node.props.onPointerdown(pointer(...from)); svg().props.onPointermove(pointer(...to));
}
describe("polygon v2 overlay interaction", () => {
  it.each([false, true])("renders every ring with evenodd fill, inverted=%s", async inverted => {
    const mask = holedMask(); mask.inverted = inverted; await mountMask(mask);
    expect(fill().props["fill-rule"]).toBe("evenodd");
    expect(fill().props.d).toContain("M100,100L900,100L900,900L100,900Z");
    expect(fill().props.d).toContain("M400,400L600,400L600,600L400,600Z");
    expect(fill().props.d.match(/M/g)).toHaveLength(inverted ? 3 : 2);
    expect(all().filter(n => n.props["data-hole"] !== undefined)).toHaveLength(1);
    expect(all().filter(n => n.props["data-hole-vertex"] !== undefined)).toHaveLength(4);
  });
  it.each([[.55,.45,.05,-.05],[1,0,.1,-.1]])("moves all rings together toward (%s,%s) with boundary clamping", async (x,y,dx,dy) => {
    const mask = holedMask(); await mountMask(mask);
    drag(handle("data-testid", "polygon-move"), [.5,.5], [x,y]); await vue.nextTick();
    expect(update).not.toHaveBeenCalled();
    svg().props.onPointerup(pointer(x,y)); expect(update).toHaveBeenCalledOnce();
    const [points, holes] = update.mock.calls[0]!;
    [points, ...holes].forEach((ring: polygon.PolygonRing, r: number) => ring.forEach((p,i) => {
      const before = [mask.points, ...(mask.version === 2 ? mask.holes : [])][r]![i]!;
      expect(p[0]-before[0]).toBeCloseTo(dx); expect(p[1]-before[1]).toBeCloseTo(dy);
    }));
    expect(maskValidation.maskError({ ...mask, points, holes })).toBe("");
    expect(mask).toEqual(holedMask());
  });
  it("edits a hole vertex while keeping the outside and other hole vertices", async () => {
    const mask = holedMask(); await mountMask(mask);
    drag(handle("data-hole-vertex", "0:0"), [.4,.4], [.35,.4]);
    svg().props.onPointerup(pointer(.35,.4));
    expect(update).toHaveBeenCalledExactlyOnceWith(mask.points, [[[.35,.4],[.6,.4],[.6,.6],[.4,.6]]]);
    expect(mask).toEqual(holedMask());
  });
  it.each([
    ["data-vertex", 0, [.1,.1], [.7,.7]],
    ["data-hole-vertex", "0:0", [.4,.4], [.1,.4]],
  ] as const)("rejects invalid %s editing without committing or hiding the hole", async (attribute,value,from,to) => {
    const mask = holedMask(); await mountMask(mask); const originalPath = fill().props.d;
    drag(handle(attribute,value), [...from], [...to]); await vue.nextTick();
    svg().props.onPointerup(pointer(to[0],to[1])); await vue.nextTick();
    expect(update).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled();
    expect(fill().props.d).toBe(originalPath);
    expect(all().find(n => n.props.role === "status")?.text).toContain("未提交");
    expect(mask).toEqual(holedMask());
  });
  it.each(["Escape", "pointercancel", "lostpointercapture", "blur", "resize"])("cancels all contour changes on %s", async interruption => {
    const mask = holedMask(); await mountMask(mask); const originalPath = fill().props.d;
    drag(handle("data-testid", "polygon-move"), [.5,.5], [.55,.45]); await vue.nextTick();
    expect(fill().props.d).not.toBe(originalPath);
    if (interruption === "Escape") key({ key: "Escape", code: "Escape" });
    else if (interruption === "blur" || interruption === "resize") handlers.get(interruption)!({});
    else svg().props["on" + interruption[0]!.toUpperCase() + interruption.slice(1)](pointer(.55,.45));
    await vue.nextTick(); svg().props.onPointerup(pointer(.55,.45));
    expect(fill().props.d).toBe(originalPath); expect(update).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled();
  });
  it("keeps automatic holes in easy mode without professional handles", async () => {
    await mountMask(holedMask(), { autoClose: true });
    expect(fill().props.d.match(/M/g)).toHaveLength(2); expect(fill().props["fill-rule"]).toBe("evenodd");
    expect(all().filter(n => n.type === "circle")).toHaveLength(0);
  });
  it("does not commit an invalid redrawn outside or lose the pending path", async () => {
    await mountMask(holedMask(), { drawing: true, tolerance: .4 });
    point(60,40); point(180,40); point(180,120); point(60,120); await vue.nextTick();
    key(); await vue.nextTick();
    expect(commit).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled();
    expect(all().find(n => n.type === "polyline")?.props.points.split(" ")).toHaveLength(4);
    expect(all().find(n => n.props.role === "status")?.text).toContain("空洞");
  });
});
