import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse, compileScript } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Compile the actual shared component so event wiring and locked-state changes are exercised.
const compiled = compileScript(parse(readFileSync(fileURLToPath(new URL("../src/components/Modal.vue", import.meta.url)), "utf8")).descriptor,
  { id: "modal-interaction", inlineTemplate: true, templateOptions: { compilerOptions: { hoistStatic: false } } });
const code = ts.transpileModule(compiled.content, { compilerOptions: { module: ts.ModuleKind.CommonJS,
  target: ts.ScriptTarget.ES2022 } }).outputText;
class MemoryNode {
  children: MemoryNode[] = []; parent: MemoryNode | null = null;
  props: Record<string, any> = {}; text = ""; isConnected = true;
  showModal = vi.fn(); close = vi.fn(); focus = vi.fn(() => { documentState.activeElement = this; });
  closest = vi.fn(() => null);
  getBoundingClientRect = () => ({ left: 100, top: 100, right: 600, bottom: 500 });
  constructor(public type: string) { vue.markRaw(this); }
}
const documentState: { activeElement: MemoryNode | null } = { activeElement: null };
const closed = vi.fn(), handlers = new Map<string, () => void>();
let controls: MemoryNode[] = [];
const modules: Record<string, unknown> = { vue, "./Icon.vue": { default: { render: () => null } },
  "../domain/focus-navigation": { focusableControls: () => controls } };
const component = { exports: {} as { default: vue.Component } };
new Function("require", "module", "exports", code)((name: string) => {
  if (!(name in modules)) throw new Error("Unexpected import: " + name);
  return modules[name];
}, component, component.exports);
const renderer = vue.createRenderer<MemoryNode, MemoryNode>({
  createElement: type => new MemoryNode(type), createText: text => Object.assign(new MemoryNode("text"), { text }),
  createComment: () => new MemoryNode("comment"), setText: (n, text) => { n.text = text; },
  setElementText: (n, text) => { n.text = text; }, patchProp: (n, key, _old, value) => { n.props[key] = value; },
  insert: (node, parent, anchor) => { node.parent = parent; const at = anchor ? parent.children.indexOf(anchor) : -1;
    if (at < 0) parent.children.push(node); else parent.children.splice(at, 0, node); },
  remove: node => { if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1); },
  parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
});
let app: vue.App, root: MemoryNode, trigger: MemoryNode;
const locked = vue.ref(false);
function all(node = root): MemoryNode[] { return [node, ...node.children.flatMap(child => all(child))]; }
function modal() { return all().find(n => n.type === "dialog")!; }
function mount() {
  root = new MemoryNode("root");
  app = renderer.createApp({ setup: () => () => vue.h(component.exports.default,
    { title: "导出照片", locked: locked.value, onClose: closed }, { default: () => vue.h("input") }) });
  app.mount(root);
}
function event(overrides: Record<string, unknown> = {}) {
  return { target: modal(), clientX: 30, clientY: 30, pointerId: 7, isPrimary: true, button: 0,
    detail: 1, preventDefault: vi.fn(), ...overrides };
}
function dispatch(name: string, overrides: Record<string, unknown> = {}) {
  const e = event(overrides); modal().props[name]?.(e); return e;
}
function tap(overrides: Record<string, unknown> = {}) {
  dispatch("onPointerdown", overrides); dispatch("onPointerup", overrides); dispatch("onClick", overrides);
}
beforeEach(() => {
  vi.clearAllMocks(); handlers.clear(); locked.value = false; controls = [];
  trigger = new MemoryNode("button"); documentState.activeElement = trigger;
  vi.stubGlobal("document", documentState);
  vi.stubGlobal("window", { addEventListener: (name: string, fn: () => void) => handlers.set(name, fn),
    removeEventListener: (name: string) => handlers.delete(name) });
});
afterEach(() => { app?.unmount(); vi.unstubAllGlobals(); });

describe("shared dialog deliberate dismissal", () => {
  it("ignores a click in the dialog's own padding", () => { mount(); tap({ clientX: 110, clientY: 110 }); expect(closed).not.toHaveBeenCalled(); });
  it("ignores a drag from an input into the backdrop", () => {
    mount(); dispatch("onPointerdown", { target: all().find(n => n.type === "input"), clientX: 200, clientY: 200 });
    dispatch("onPointerup"); dispatch("onClick"); expect(closed).not.toHaveBeenCalled();
  });
  it("ignores a drag that ends on the dialog padding", () => {
    mount(); dispatch("onPointerdown"); dispatch("onPointerup", { clientX: 110, clientY: 110 });
    dispatch("onClick", { clientX: 110, clientY: 110 }); expect(closed).not.toHaveBeenCalled();
  });
  it("closes once for a primary pointer gesture wholly on the backdrop", () => {
    mount(); tap(); expect(closed).toHaveBeenCalledTimes(1); dispatch("onClick"); expect(closed).toHaveBeenCalledTimes(1);
  });
  it.each([{ button: 2 }, { isPrimary: false }, { detail: 0 }])("does not dismiss for a non-primary or synthetic click %j", overrides => {
    mount(); tap(overrides); expect(closed).not.toHaveBeenCalled();
  });
  it("ignores unmatched pointer releases", () => {
    mount(); dispatch("onPointerdown"); dispatch("onPointerup", { pointerId: 9 }); dispatch("onClick"); expect(closed).not.toHaveBeenCalled();
  });
  it("clears a cancelled touch gesture", () => {
    mount(); dispatch("onPointerdown"); dispatch("onPointercancel"); dispatch("onPointerup"); dispatch("onClick"); expect(closed).not.toHaveBeenCalled();
  });
  it("clears a gesture on window blur", () => {
    mount(); dispatch("onPointerdown"); handlers.get("blur")?.(); dispatch("onPointerup"); dispatch("onClick"); expect(closed).not.toHaveBeenCalled();
  });
  it("does not replay a backdrop click after a locked task finishes", async () => {
    mount(); dispatch("onPointerdown"); locked.value = true; await vue.nextTick();
    locked.value = false; await vue.nextTick(); dispatch("onPointerup"); dispatch("onClick"); expect(closed).not.toHaveBeenCalled();
  });
  it("blocks backdrop and Escape while locked, then allows an explicit close", async () => {
    locked.value = true; mount(); tap(); const cancelled = dispatch("onCancel");
    expect(cancelled.preventDefault).toHaveBeenCalled(); expect(closed).not.toHaveBeenCalled();
    expect(all().find(n => n.type === "button")!.props.disabled).toBe(true);
    locked.value = false; await vue.nextTick(); dispatch("onCancel"); expect(closed).toHaveBeenCalledTimes(1);
  });
  it("keeps keyboard focus cycling and returns it to the original trigger", () => {
    mount(); controls = [new MemoryNode("button"), new MemoryNode("input")];
    documentState.activeElement = controls[1]!; const forward = dispatch("onKeydown", { key: "Tab", shiftKey: false });
    expect(forward.preventDefault).toHaveBeenCalled(); expect(documentState.activeElement).toBe(controls[0]);
    dispatch("onKeydown", { key: "Tab", shiftKey: true }); expect(documentState.activeElement).toBe(controls[1]);
    const native = modal(); expect(native.showModal).toHaveBeenCalledTimes(1);
    app.unmount(); expect(native.close).toHaveBeenCalledTimes(1); expect(trigger.focus).toHaveBeenCalledTimes(1);
    expect(handlers.size).toBe(0);
  });
});
