import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compileScript, parse } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PolygonMask } from "../src/api/types";
import * as localEdge from "../src/domain/local-edge";
import * as selection from "../src/domain/smart-selection";
import * as polygon from "../src/domain/polygon-geometry";
import * as validation from "../src/domain/mask-validation";
import * as keyboard from "../src/domain/keyboard-navigation";
import * as polygonKeyboard from "../src/domain/polygon-keyboard";
import * as transform from "../src/domain/overlay-transform";

// Render the production SFC, including its observer and template, without a browser.
const descriptor = parse(readFileSync(fileURLToPath(new URL("../src/components/PolygonSelectionOverlay.vue", import.meta.url)), "utf8")).descriptor;
const script = compileScript(descriptor, {
  id: "r46-polygon-handle-size", inlineTemplate: true,
  templateOptions: { compilerOptions: { hoistStatic: false } },
});
const code = ts.transpileModule(script.content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const modules: Record<string, unknown> = {
  vue, "../domain/smart-selection": selection, "../domain/local-edge": localEdge, "../domain/polygon-geometry": polygon,
  "../domain/mask-validation": validation, "../domain/keyboard-navigation": keyboard,
  "../domain/polygon-keyboard": polygonKeyboard, "../domain/overlay-transform": transform,
};
const component = { exports: {} as { default: vue.Component } };
new Function("require", "module", "exports", code)((name: string) => {
  if (!(name in modules)) throw new Error("Unexpected dependency: " + name);
  return modules[name];
}, component, component.exports);

let frame: { left: number; top: number; width: number; height: number };
let patches: number;
let focused: MemoryNode | undefined;
class MemoryNode {
  children: MemoryNode[] = [];
  parent: MemoryNode | null = null;
  props: Record<string, any> = {};
  text = "";
  constructor(public type: string) { vue.markRaw(this); }
  getBoundingClientRect = vi.fn(() => ({ x: frame.left, y: frame.top, ...frame }));
  focus() { focused = this; this.props.onFocus?.(); }
}
const renderer = vue.createRenderer<MemoryNode, MemoryNode>({
  createElement: type => new MemoryNode(type),
  createText: text => Object.assign(new MemoryNode("text"), { text }),
  createComment: () => new MemoryNode("comment"),
  setText: (node, text) => { node.text = text; },
  setElementText: (node, text) => { node.text = text; node.children = []; },
  patchProp: (node, key, _old, value) => { node.props[key] = value; patches++; },
  insert: (node, parent, anchor) => {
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
class TestResizeObserver {
  static instances: TestResizeObserver[] = [];
  target: MemoryNode | undefined;
  observe = vi.fn((target: MemoryNode) => { this.target = target; });
  disconnect = vi.fn(() => { this.target = undefined; });
  constructor(private callback: ResizeObserverCallback) { TestResizeObserver.instances.push(this); }
  notify() {
    this.callback([{ target: this.target, contentRect: { ...frame } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
}
const update = vi.fn(), commit = vi.fn(), cancel = vi.fn();
let app: vue.App | undefined, root: MemoryNode;
let state: { mask: PolygonMask; drawing: boolean; autoClose: boolean; panning: boolean; showOverlay: boolean };
function all(node = root): MemoryNode[] { return [node, ...node.children.flatMap(child => all(child))]; }
function svg() { return all().find(node => node.type === "svg")!; }
function handles() { return all().filter(node => node.type === "circle"); }
function observer() { return TestResizeObserver.instances[0]!; }
function sample(): PolygonMask {
  return { kind: "POLYGON", version: 2, inverted: false, feather: .02,
    points: [[.12, .15], [.82, .15], [.82, .75], [.12, .75]],
    holes: [[[.3, .3], [.5, .3], [.5, .5], [.3, .5]]],
  };
}
async function mount() {
  app = renderer.createApp({ setup: () => () => vue.h(component.exports.default, {
    ...state, imageUrl: "", tolerance: 0, onUpdate: update, onCommit: commit, onCancel: cancel,
  }) });
  app.mount(root);
  await vue.nextTick();
}
async function resize(width: number, height: number) {
  frame = { ...frame, width, height };
  observer().notify();
  await vue.nextTick();
}

// Independently apply SVG's transform list (right to left), then its viewBox.
// Assert displayed geometry rather than copying the component's radius formula.
function displayBounds(node: MemoryNode) {
  const operations = [...String(node.props.transform ?? "").matchAll(/([a-z]+)\(([^)]*)\)/gi)];
  const [minX, minY, viewWidth, viewHeight] = String(svg().props.viewBox).split(/\s+/).map(Number) as [number, number, number, number];
  const project = (x: number, y: number) => {
    for (const operation of [...operations].reverse()) {
      const values = operation[2]!.trim().split(/[\s,]+/).map(Number);
      if (operation[1] === "translate") { x += values[0]!; y += values[1] ?? 0; }
      else if (operation[1] === "scale") { x *= values[0]!; y *= values[1] ?? values[0]!; }
      else throw new Error("Unsupported SVG transform in sizing assertion: " + operation[1]);
    }
    return [frame.left + (x - minX) * frame.width / viewWidth, frame.top + (y - minY) * frame.height / viewHeight];
  };
  const x = Number(node.props.cx), y = Number(node.props.cy), radius = Number(node.props.r);
  const corners = [project(x - radius, y), project(x + radius, y), project(x, y - radius), project(x, y + radius)];
  const xs = corners.map(point => point[0]!), ys = corners.map(point => point[1]!);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  return { width: right - left, height: bottom - top, cx: (left + right) / 2, cy: (top + bottom) / 2 };
}
function expectFixedHandles() {
  expect(svg().props.preserveAspectRatio).toBe("none");
  expect(handles()).toHaveLength(9);
  for (const node of handles()) {
    const move = node.props["data-testid"] === "polygon-move";
    const bounds = displayBounds(node), diameter = move ? 22 : 12;
    expect(bounds.width).toBeCloseTo(diameter, 8);
    expect(bounds.height).toBeCloseTo(diameter, 8);
    expect(Math.abs(bounds.width - bounds.height)).toBeLessThanOrEqual(.1);
    const expected = move ? [.47, .45]
      : node.props["data-hole-vertex"] !== undefined
        ? (state.mask as Extract<PolygonMask, { version: 2 }>).holes[0]![Number(node.props["data-hole-vertex"].split(":")[1])]!
        : state.mask.points[Number(node.props["data-vertex"])]!;
    expect(bounds.cx).toBeCloseTo(frame.left + expected[0]! * frame.width, 8);
    expect(bounds.cy).toBeCloseTo(frame.top + expected[1]! * frame.height, 8);
    expect(node.props).toMatchObject({ role: "button", tabindex: 0, "aria-disabled": false });
    expect(node.props["aria-label"]).toBeTruthy();
    expect(node.props["aria-keyshortcuts"]).toContain("Shift+ArrowRight");
    expect(node.props.onKeydown).toBeTypeOf("function");
    expect(node.props.onPointerdown).toBeTypeOf("function");
  }
}
beforeEach(() => {
  vi.clearAllMocks(); TestResizeObserver.instances = []; patches = 0; focused = undefined;
  frame = { left: 37, top: 23, width: 800, height: 600 };
  root = new MemoryNode("stage");
  state = vue.reactive({ mask: sample(), drawing: false, autoClose: false, panning: false, showOverlay: true });
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  vi.stubGlobal("window", { innerWidth: 1280, innerHeight: 900, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
afterEach(() => { app?.unmount(); app = undefined; vi.unstubAllGlobals(); });

describe("R46 polygon handles in display CSS pixels", () => {
  const cases = [[800, 600], [600, 800], [700, 700]].flatMap(([width, height]) =>
    [.5, 1, 2].map(zoom => ({ width: width!, height: height!, zoom })));
  it.each(cases)("keeps 14/24px circular handles for $width x $height at $zoom zoom", async ({ width, height, zoom }) => {
    frame.width = width * zoom; frame.height = height * zoom;
    await mount();
    expect(TestResizeObserver.instances).toHaveLength(1);
    expect(observer().observe).toHaveBeenCalledExactlyOnceWith(svg());
    // No observer delivery is needed for the initial mount measurement.
    expectFixedHandles();
  });

  it("updates the same focused handles across zoom and window/aspect changes without editing contours", async () => {
    await mount();
    const original = JSON.stringify(state.mask), nodes = handles();
    const paths = () => all().filter(node => node.type === "path").map(node => node.props.d);
    const originalPaths = paths();
    const describedBy = nodes[0]!.props["aria-describedby"];
    nodes[0]!.focus(); await vue.nextTick();
    for (const [width, height] of [[400, 300], [800, 600], [1600, 1200], [523.75, 887.25], [1051.5, 421.25]]) {
      await resize(width!, height!);
      expectFixedHandles();
      handles().forEach((node, index) => expect(node).toBe(nodes[index]));
      expect(focused).toBe(nodes[0]);
      expect(nodes[0]!.props["aria-describedby"]).toBe(describedBy);
      expect(paths()).toEqual(originalPaths);
    }
    expect(JSON.stringify(state.mask)).toBe(original);
    expect(update).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled();
    expect(observer().observe).toHaveBeenCalledOnce();
    const before = patches;
    observer().notify(); await vue.nextTick();
    expect(patches).toBe(before); // Identical delivery does not schedule another render.
  });

  it.each([[0, 0], [0, 600], [800, 0], [NaN, 600], [800, Infinity]])(
    "safely recovers from initially unmeasurable dimensions %s x %s", async (width, height) => {
      frame.width = width; frame.height = height;
      await mount();
      for (const node of handles()) {
        expect(node.props.transform).not.toMatch(/NaN|Infinity/);
        expect(node.props.transform).toContain("scale(0 0)");
      }
      await resize(800, 600); expectFixedHandles();
      await resize(0, 0);
      for (const node of handles()) expect(node.props.transform).not.toMatch(/NaN|Infinity/);
      await resize(1600, 1200); expectFixedHandles();
      expect(update).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled();
    },
  );

  it("keeps professional/easy, panning and drawing control visibility and focus rules", async () => {
    await mount(); expectFixedHandles();
    state.showOverlay = false; await vue.nextTick(); expectFixedHandles();
    state.panning = true; await vue.nextTick();
    handles().forEach(node => expect(node.props).toMatchObject({ tabindex: -1, "aria-disabled": true }));
    state.panning = false; state.autoClose = true; await vue.nextTick();
    expect(handles()).toHaveLength(0);
    await resize(400, 300);
    state.autoClose = false; await vue.nextTick(); expectFixedHandles();
    state.drawing = true; await vue.nextTick(); expect(handles()).toHaveLength(0);
    state.drawing = false; await vue.nextTick(); expectFixedHandles();
    expect(update).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled();
  });

  it("disconnects on unmount and ignores a late observer delivery", async () => {
    await mount(); const observedSvg = svg(), ro = observer();
    app!.unmount(); app = undefined;
    expect(ro.disconnect).toHaveBeenCalledOnce(); expect(ro.target).toBeUndefined();
    const reads = observedSvg.getBoundingClientRect.mock.calls.length, before = patches;
    ro.notify(); await vue.nextTick();
    expect(observedSvg.getBoundingClientRect).toHaveBeenCalledTimes(reads);
    expect(patches).toBe(before);
    expect(update).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled();
  });
});
