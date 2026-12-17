import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse, compileScript } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AlphaMask, BrushStroke, Recipe } from "../src/api/types";
import type { AlphaInspection } from "../src/stores/canvas-view";
import * as refine from "../src/domain/alpha-refine";
import * as transform from "../src/domain/alpha-transform";
import * as focusDomain from "../src/domain/mask-focus";
import * as brush from "../src/domain/brush";
import * as inspection from "../src/domain/alpha-inspection";
import { defaultRecipe } from "../src/domain/recipe";
import workerInspection from "./fixtures/r57-inspection-worker.json";

// Compile the real SFC and mount it with Vue's in-memory renderer. No DOM/browser,
// API server, image files, or alternate implementation of the overlay is used.
const width = 20, height = 12, count = width * height;
let table: Uint8ClampedArray, sourceAlpha: Uint8ClampedArray, modelPixels: Uint8ClampedArray;
let frames: Map<number, FrameRequestCallback>, frameId: number;
const api = {
  draft: vi.fn(async (_photo: string, _version: number, _basis: string, recipe: Recipe) => {
    const mask = recipe.localAdjustments[0].mask as AlphaMask;
    modelPixels = new Uint8ClampedArray(count * 4);
    const weights = mask.version === 4
      ? transform.transformedAlpha(Float32Array.from(table, value => value / 255), width, height, mask)
      : transform.translatedAlpha(Float32Array.from(table, value => value / 255), width, height, mask.offsetX ?? 0, mask.offsetY ?? 0);
    for (let i = 0; i < count; i++) modelPixels[i * 4 + 3] = Math.round(weights[i]! * sourceAlpha[i]!);
    return { revisionId: "basis", draftHash: "alpha-guide-hash", previewQuality: "EXACT", jobId: "job", renderKey: "render" };
  }),
  job: vi.fn(async () => ({ photoId: "photo", revisionId: "basis", state: "SUCCEEDED",
    request: { renderKey: "render", draftHash: "alpha-guide-hash" }, artifacts: [{ role: "PREVIEW", mime: "image/png", id: "guide" }] })),
};
const source = readFileSync(fileURLToPath(new URL("../src/components/AlphaMaskOverlay.vue", import.meta.url)), "utf8");
const script = compileScript(parse(source).descriptor, { id: "r42-alpha", inlineTemplate: true });
const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const modules: Record<string, unknown> = { vue, "../api/client": { api, artifactUrl: () => "guide" },
  "../domain/alpha-refine": refine, "../domain/recipe": { recipeHash: async () => "hash" },
  "../domain/alpha-transform": transform, "../domain/mask-focus": focusDomain, "../domain/brush": brush, "../domain/alpha-inspection": inspection };
const compiled = { exports: {} as { default: vue.Component } };
new Function("require", "module", "exports", code)((id: string) => {
  if (!(id in modules)) throw new Error(`Unexpected component dependency: ${id}`);
  return modules[id];
}, compiled, compiled.exports);
const Overlay = compiled.exports.default;

class MemoryNode {
  children: MemoryNode[] = []; parent: MemoryNode | null = null;
  pixels = new Uint8ClampedArray(count * 4); props: Record<string, unknown> = {};
  get width() { return width; }
  set width(_value: number) { this.pixels.fill(0); }
  get height() { return height; }
  set height(_value: number) { this.pixels.fill(0); }
  constructor(public type: string) {}
  style: Record<string, string> = {}; dataset: Record<string, string> = {};
  getBoundingClientRect() { return { width, height, left: 0, top: 0, right: width, bottom: height }; }
  closest() { return this; }
  getContext() { return {
    setTransform() {}, resetTransform() {}, translate() {}, rotate() {}, scale() {},
    drawImage: (image: { src: string }) => {
      if (image.src === "guide") this.pixels.set(modelPixels);
      else for (let i = 0; i < count; i++) this.pixels.set([i % 251, 84, 208, sourceAlpha[i]!], i * 4);
    },
    getImageData: () => ({ data: this.pixels.slice() }),
    createImageData: () => ({ data: new Uint8ClampedArray(count * 4) }),
    clearRect: () => this.pixels.fill(0),
    putImageData: (image: { data: Uint8ClampedArray }) => { this.pixels.set(image.data); },
  }; }
}
const renderer = vue.createRenderer<MemoryNode, MemoryNode>({
  createElement: tag => new MemoryNode(tag), createText: () => new MemoryNode("text"),
  createComment: () => new MemoryNode("comment"), setText() {}, setElementText() {},
  patchProp: (node, key, _previous, value) => { node.props[key] = value; },
  insert: (node, parent, anchor) => { node.parent = parent; const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index < 0) parent.children.push(node); else parent.children.splice(index, 0, node); },
  remove: node => { if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1); },
  parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
});
let root: MemoryNode, readiness: boolean[];
const mask = (patch: Partial<AlphaMask> = {}): AlphaMask => ({ kind: "ALPHA", version: 3, classes: [],
  feather: .01, inverted: false, offsetX: .5, offsetY: 0, strokes: [], ...patch });
const pending: BrushStroke = { mode: "ERASE", radius: .2, hardness: 1, opacity: 1, points: [[.5, .5]] };
const render = (current: AlphaMask, base: AlphaMask, stroke: BrushStroke | null = null, inspection: AlphaInspection = "overlay", showOverlay = true, fine = false) => renderer.render(vue.h(Overlay, {
  mask: current, baseMask: base, photoId: "photo", version: 1, basisId: "basis", recipe: defaultRecipe(),
  sourceUrl: "source", pending: stroke, showOverlay, inspection, aspect: width / height,
  sourceWidth: fine ? width : undefined, sourceHeight: fine ? height : undefined, fine,
  onReady: (value: boolean) => readiness.push(value),
}), root);
async function paint() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(150); await vue.nextTick();
  const batch = [...frames.values()]; frames.clear(); batch.forEach(callback => callback(0));
}
function alpha() {
  const canvas = root.children.find(node => node.type === "canvas")!;
  return Uint8ClampedArray.from({ length: count }, (_, i) => canvas.pixels[i * 4 + 3]!);
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  root = new MemoryNode("root"); readiness = []; table = new Uint8ClampedArray(count).fill(255);
  sourceAlpha = new Uint8ClampedArray(count).fill(255); frames = new Map(); frameId = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("Image", class { onload?: () => void; value = ""; naturalWidth = width; naturalHeight = height;
    set src(value: string) { this.value = value; queueMicrotask(() => this.onload?.()); }
    get src() { return this.value; }
  });
});
afterEach(() => { renderer.render(null, root); vi.unstubAllGlobals(); vi.useRealTimers(); vi.clearAllMocks(); });

describe("R42 ALPHA overlay source coordinates", () => {
  it("restores clipped model regions while dragging a saved v3 translation back", async () => {
    const base = mask(); render(base, base); await paint();
    expect(alpha().filter(value => value === 112)).toHaveLength(count / 2);
    render(mask({ offsetX: 0 }), base); await paint();
    expect(alpha()).toEqual(new Uint8ClampedArray(count).fill(112));
    expect(api.draft).toHaveBeenCalledTimes(1);
  });
  it("preserves a model hole when moving back, including the far edge", async () => {
    for (let y = 4; y < 8; y++) for (let x = 13; x < 17; x++) table[y * width + x] = 0;
    const base = mask(); render(base, base); await paint();
    render(mask({ offsetX: 0 }), base); await paint();
    expect(alpha()).toEqual(Uint8ClampedArray.from(table, value => Math.round(value * 112 / 255)));
  });
  it("reuses the original seed after releasing v3 movement without changing legacy feather", async () => {
    const base = mask(); render(base, base); await paint();
    const moved = mask({ offsetX: .25 }); render(moved, moved); await paint();
    expect(api.draft).toHaveBeenCalledTimes(1);
    expect((api.draft.mock.calls[0]![3].localAdjustments[0]!.mask as AlphaMask).feather).toBe(.01);
    expect(base.feather).toBe(.01); expect(moved.feather).toBe(.01);
    const expected = Uint8ClampedArray.from({ length: count }, (_, i) => i % width >= 5 ? 112 : 0);
    expect(alpha()).toEqual(expected);
  });
  it.each(["ADD", "ERASE"] as const)("keeps %s pending/committed strokes aligned after scale and rotation", async mode => {
    table.fill(128);
    const base = mask({ version: 4, offsetX: .1, offsetY: -.1, scale: .5, rotation: 90 });
    const visible = { ...pending, mode, hardness: .4, opacity: .65 };
    render(base, base, visible); await paint(); const before = alpha();
    const committed = { ...base, strokes: [transform.alphaStroke(base, visible, -1, width / height)] };
    render(committed, committed); await paint();
    expect(alpha()).toEqual(before); expect(api.draft).toHaveBeenCalledTimes(1);
  });
  it.each([3, 4] as const)("does not move a source transparency hole with the v%s model", async version => {
    for (let y = 0; y < height; y++) sourceAlpha.fill(0, y * width, y * width + 5);
    const base = mask(version === 3 ? {} : { version: 4, offsetX: 0, scale: 1, rotation: 180 });
    render(base, base); await paint(); await paint();
    const expected = Uint8ClampedArray.from({ length: count }, (_, i) => i % width >= (version === 3 ? 10 : 5) ? 112 : 0);
    expect(alpha()).toEqual(expected);
    const saved = { ...base, offsetX: -.25 };
    render(saved, saved); await paint(); await paint();
    const moved = Uint8ClampedArray.from({ length: count }, (_, i) => i % width >= 5 && i % width < 15 ? 112 : 0);
    expect(alpha()).toEqual(moved);
    expect(api.draft.mock.calls.at(-1)![3].localAdjustments[0]!.mask).toMatchObject({ version, offsetX: -.25, strokes: [], feather: .01 });
  });
  it.each(["ADD", "ERASE"] as const)("keeps transparent-source %s strokes aligned without another render", async mode => {
    sourceAlpha.fill(0, 0, width); sourceAlpha.fill(128, width, 2 * width); table.fill(128);
    const base = mask({ version: 4, offsetX: .1, offsetY: -.1, scale: .5, rotation: 90 });
    const visible = { ...pending, mode, hardness: .4, opacity: .65 };
    render(base, base); await paint();
    // Source pixels drawn for inspection must never leak into the overlay.
    expect(alpha().every(value => value === 0)).toBe(true);
    await paint(); const requests = api.draft.mock.calls.length;
    render(base, base, visible); await paint(); const before = alpha();
    const saved = { ...base, strokes: [transform.alphaStroke(base, visible, -1, width / height)] };
    render(saved, saved); await paint();
    expect(alpha()).toEqual(before); expect(api.draft).toHaveBeenCalledTimes(requests);
  });
  it("coalesces transparent-source transform changes and cancels obsolete requests", async () => {
    sourceAlpha.fill(0, 0, width);
    const base = mask(); render(base, base); await paint(); await paint();
    const requests = api.draft.mock.calls.length; readiness = [];
    render({ ...base, offsetX: .25 }, base); await vue.nextTick();
    render({ ...base, offsetX: 0 }, base); await paint();
    // PhotoCanvas cancels the active gesture if ready becomes false mid-drag.
    expect(readiness).not.toContain(false);
    expect(api.draft).toHaveBeenCalledTimes(requests + 1);
    expect(api.draft.mock.calls.at(-1)![3].localAdjustments[0]!.mask).toMatchObject({ offsetX: 0 });
    expect(alpha()).toEqual(Uint8ClampedArray.from(sourceAlpha, value => Math.round(value * 112 / 255)));
  });
  it("disables editing when model settings change or a transformed guide fails", async () => {
    sourceAlpha.fill(0, 0, width);
    const base = mask(); render(base, base); await paint(); await paint();
    readiness = [];
    const feathered = { ...base, feather: .02 };
    render(feathered, feathered); await vue.nextTick();
    expect(readiness.at(-1)).toBe(false);
    await paint(); expect(readiness.at(-1)).toBe(true);
    api.draft.mockRejectedValueOnce(new Error("guide failed"));
    render({ ...feathered, offsetX: 0 }, feathered); await paint();
    expect(readiness.at(-1)).toBe(false);
    expect(root.children.find(node => node.type === "canvas")!.props["data-ready"]).toBe(false);
  });
  it("keeps source transparency fixed at the destination through inversion and manual ADD", async () => {
    sourceAlpha.fill(0, 0, width); sourceAlpha.fill(128, width, 2 * width);
    table.fill(128);
    const base = mask({ version: 4, offsetX: 0, scale: 1, rotation: 0, inverted: true });
    render(base, base, { ...pending, mode: "ADD" }); await paint(); await paint();
    expect(root.children.find(node => node.type === "canvas")!.props["data-ready"]).toBe(true);
    expect([...alpha().slice(0, width)]).toEqual(Array(width).fill(0));
    expect(alpha().some(value => value > 0)).toBe(true);
    expect(alpha().every((value, i) => value <= Math.round(sourceAlpha[i]! * 112 / 255))).toBe(true);
  });
});


describe("R43 monochrome alpha inspection", () => {
  const pixels = () => root.children.find(node => node.type === "canvas")!.pixels;
  it.each([3, 4] as const)("shows exact 8-bit alpha in RGB for v%d without a new model request", async version => {
    const levels = [0, 1, 32, 64, 128, 191, 254, 255];
    table = Uint8ClampedArray.from({ length: count }, (_, i) => levels[i % levels.length]!);
    const base = mask({ version, offsetX: 0, offsetY: 0, scale: 1, rotation: 0 });
    render(base, base); await paint(); const requests = api.draft.mock.calls.length;
    render(base, base, null, "matte"); await paint();
    for (let i = 0; i < count; i++) expect([...pixels().slice(i * 4, i * 4 + 4)]).toEqual([table[i], table[i], table[i], 255]);
    expect(api.draft).toHaveBeenCalledTimes(requests); expect(readiness.at(-1)).toBe(true);
    render(base, base); await paint();
    expect(alpha()).toEqual(Uint8ClampedArray.from(table, value => Math.round(value * 112 / 255)));
    expect(api.draft).toHaveBeenCalledTimes(requests);
  });
  it.each([false, true])("keeps transparent source pixels black with inversion=%s", async inverted => {
    sourceAlpha.fill(0, 0, width); sourceAlpha.fill(128, width, 2 * width); table.fill(128);
    const base = mask({ version: 4, offsetX: 0, scale: 1, rotation: 0, inverted });
    render(base, base, null, "matte"); await paint(); await paint();
    for (let i = 0; i < count; i++) {
      const modelAlpha = Math.round(128 * sourceAlpha[i]! / 255);
      const expected = inverted ? sourceAlpha[i]! - modelAlpha : modelAlpha;
      expect([...pixels().slice(i * 4, i * 4 + 4)]).toEqual([expected, expected, expected, 255]);
    }
  });
  it.each(["ADD", "ERASE"] as const)("keeps pending and committed %s strokes identical in monochrome", async mode => {
    table.fill(128);
    const base = mask({ version: 4, offsetX: .1, offsetY: -.1, scale: .7, rotation: 20 });
    const stroke = { ...pending, mode, hardness: .4, opacity: .65 };
    render(base, base, stroke, "matte"); await paint(); const before = pixels().slice(), requests = api.draft.mock.calls.length;
    const saved = { ...base, strokes: [transform.alphaStroke(base, stroke, -1, width / height)] };
    render(saved, saved, null, "matte"); await paint();
    expect(pixels()).toEqual(before); expect(api.draft).toHaveBeenCalledTimes(requests);
  });
  it("clears the black/white surface when hidden and redraws it without changing the mask", async () => {
    const base = mask({ offsetX: 0 }); render(base, base, null, "matte"); await paint();
    const before = pixels().slice(), requests = api.draft.mock.calls.length;
    render(base, base, null, "matte", false); await paint(); expect(pixels().every(v => v === 0)).toBe(true);
    render(base, base, null, "matte", true); await paint(); expect(pixels()).toEqual(before);
    expect(api.draft).toHaveBeenCalledTimes(requests);
  });
});

describe("professional edge inspection over solid colors", () => {
  it.each([['on-white', 255], ['on-gray', 128], ['on-black', 0]] as const)("composites source RGB and effective alpha for %s", async (view, level) => {
    const base = mask({ offsetX: 0, inverted: true });
    table = Uint8ClampedArray.from({ length: count }, (_, i) => [0, 128, 255][i % 3]!);
    sourceAlpha = Uint8ClampedArray.from({ length: count }, (_, i) => [0, 64, 128, 255][i % 4]!);
    render(base, base, null, 'matte'); await paint(); await paint();
    const requests = api.draft.mock.calls.length;
    render(base, base, null, view); await paint();
    const pixels = root.children.find(node => node.type === 'canvas')!.pixels;
    for (let i = 0; i < count; i++) {
      const expected = workerInspection.outputs[view][i]!;
      expect([...pixels.slice(4 * i, 4 * i + 4)]).toEqual([...expected, 255]);
    }
    expect(api.draft).toHaveBeenCalledTimes(requests);
  });
  it.each(['on-white', 'on-gray', 'on-black'] as const)("uses the same Worker colour in the 100% fine viewport for %s", async view => {
    const base = mask({ offsetX: 0, inverted: true });
    table = Uint8ClampedArray.from({ length: count }, (_, i) => [0, 128, 255][i % 3]!);
    sourceAlpha = Uint8ClampedArray.from({ length: count }, (_, i) => [0, 64, 128, 255][i % 4]!);
    render(base, base, null, view, true, true); await paint(); await paint();
    const canvases = root.children.filter(node => node.type === 'canvas');
    const fine = canvases[1]!;
    expect(fine.dataset.pixelExact).toBe('true');
    for (let i = 0; i < count; i++) {
      expect([...fine.pixels.slice(4 * i, 4 * i + 4)]).toEqual([...workerInspection.outputs[view][i]!, 255]);
    }
    expect(fine.pixels).toEqual(canvases[0]!.pixels);
  });
  it('shows a pending eraser stroke and the committed stroke in the same position', async () => {
    const base = mask({ offsetX: 0 });
    const pixels = () => root.children.find(node => node.type === 'canvas')!.pixels.slice();
    render(base, base, null, 'on-white'); await paint(); const before = pixels();
    render(base, base, pending, 'on-white'); await paint(); const live = pixels();
    expect(live).not.toEqual(before);
    const updated = { ...base, strokes: [pending] };
    render(updated, updated, null, 'on-white'); await paint(); expect(pixels()).toEqual(live);
    expect(api.draft).toHaveBeenCalledTimes(1);
  });
});
