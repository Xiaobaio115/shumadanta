import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse, compileScript } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Compile the real SFC; exercise its v-model callbacks and submission handlers.
const ws = vue.reactive({ projectId: "a", filters: { albumId: "" }, albums: [], selection: ["p1"],
  selectedPhotos: [], organizationBusy: false, createAlbum: vi.fn(), organizeSelection: vi.fn(), updateAlbum: vi.fn() });
const source = readFileSync(fileURLToPath(new URL("../src/components/LibraryOrganizationPanel.vue", import.meta.url)), "utf8");
const compiled = compileScript(parse(source).descriptor, { id: "organization-drafts", inlineTemplate: true,
  templateOptions: { compilerOptions: { hoistStatic: false } } });
const code = ts.transpileModule(compiled.content, { compilerOptions: { module: ts.ModuleKind.CommonJS,
  target: ts.ScriptTarget.ES2022 } }).outputText;
const modules: Record<string, unknown> = { vue: { ...vue, vModelText: {}, vModelSelect: {} },
  "../stores/workspace": { useWorkspace: () => ws } };
const component = { exports: {} as { default: vue.Component } };
new Function("require", "module", "exports", code)((name: string) => {
  if (!(name in modules)) throw new Error("Unexpected import: " + name);
  return modules[name];
}, component, component.exports);
class MemoryNode {
  children: MemoryNode[] = []; parent: MemoryNode | null = null;
  props: Record<string, any> = {}; text = "";
  constructor(public type: string) {}
}
const renderer = vue.createRenderer<MemoryNode, MemoryNode>({
  createElement: type => new MemoryNode(type), createText: text => Object.assign(new MemoryNode("text"), { text }),
  createComment: () => new MemoryNode("comment"), setText: (n, text) => { n.text = text; },
  setElementText: (n, text) => { n.text = text; }, patchProp: (n, key, _old, value) => { n.props[key] = value; },
  insert: (node, parent, anchor) => { node.parent = parent; const at = anchor ? parent.children.indexOf(anchor) : -1;
    if (at < 0) parent.children.push(node); else parent.children.splice(at, 0, node); },
  remove: node => { if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1); },
  parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
});
let app: vue.App, root: MemoryNode;
function all(node = root): MemoryNode[] { return [node, ...node.children.flatMap(child => all(child))]; }
function input(index: number) { return all().filter(n => n.type === "input")[index]!; }
function select(label: string) { return all().find(n => n.type === "select" && n.props["aria-label"] === label)!; }
function edit(n: MemoryNode, value: string) { n.props["onUpdate:modelValue"](value); }
function submit(index: number) { return all().filter(n => n.type === "form")[index]!.props.onSubmit({ preventDefault() {} }); }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
beforeEach(() => {
  vi.resetAllMocks(); ws.projectId = "a"; ws.selection = ["p1"]; ws.organizationBusy = false;
  ws.createAlbum.mockResolvedValue({ id: "album-a" }); ws.organizeSelection.mockResolvedValue(true);
  root = new MemoryNode("root"); app = renderer.createApp(component.exports.default); app.mount(root);
});
afterEach(() => app.unmount());

describe("library organization form ownership", () => {
  it("clears the submitted album name on normal success", async () => {
    edit(input(0), "First"); await submit(0); await vue.nextTick();
    expect(ws.createAlbum).toHaveBeenCalledWith("First"); expect(input(0).props["onUpdate:modelValue"]).toBeTypeOf("function");
    expect(all().find(n => n.type === "button")!.props.disabled).toBe(true);
  });
  it("keeps the next album name typed during creation", async () => {
    const gate = deferred<object>(); ws.createAlbum.mockReturnValue(gate.promise);
    edit(input(0), "First"); const pending = submit(0); edit(input(0), "Second");
    gate.resolve({ id: "first" }); await pending; await submit(0);
    expect(ws.createAlbum.mock.calls[1]![0]).toBe("Second");
  });
  it("detects editing an album name away and back while waiting", async () => {
    const gate = deferred<object>(); ws.createAlbum.mockReturnValue(gate.promise);
    edit(input(0), "First"); const pending = submit(0); edit(input(0), "Second"); edit(input(0), "First");
    gate.resolve({ id: "first" }); await pending; await submit(0);
    expect(ws.createAlbum.mock.calls[1]![0]).toBe("First");
  });
  it("keeps album input after leaving and returning to the same project", async () => {
    const gate = deferred<object>(); ws.createAlbum.mockReturnValue(gate.promise);
    edit(input(0), "First"); const pending = submit(0);
    ws.projectId = "b"; ws.projectId = "a"; await vue.nextTick(); edit(input(0), "Next visit");
    gate.resolve({ id: "first" }); await pending; await submit(0);
    expect(ws.createAlbum.mock.calls[1]![0]).toBe("Next visit");
  });
  it("clears unchanged organization fields after success", async () => {
    edit(input(1), "saved"); edit(select("设置旗标"), "PICK"); await submit(1); await vue.nextTick();
    await submit(1); expect(ws.organizeSelection).toHaveBeenCalledTimes(1);
    expect(ws.organizeSelection).toHaveBeenCalledWith({ addTags: ["saved"], flag: "PICK" });
  });
  it("preserves the new organization draft typed during saving", async () => {
    const gate = deferred<boolean>(); ws.organizeSelection.mockReturnValue(gate.promise);
    edit(input(1), "saved"); const pending = submit(1); edit(input(1), "next"); edit(select("设置色标"), "BLUE");
    gate.resolve(true); await pending; await submit(1);
    expect(ws.organizeSelection.mock.calls[1]![0]).toEqual({ addTags: ["next"], colorLabel: "BLUE" });
  });
  it("preserves a changed tag action", async () => {
    const gate = deferred<boolean>(); ws.organizeSelection.mockReturnValue(gate.promise);
    edit(input(1), "tag"); const pending = submit(1); edit(select("标签操作"), "remove");
    gate.resolve(true); await pending; await submit(1);
    expect(ws.organizeSelection.mock.calls[1]![0]).toEqual({ removeTags: ["tag"] });
  });
  it("preserves the draft when the selection changes away and back", async () => {
    const gate = deferred<boolean>(); ws.organizeSelection.mockReturnValue(gate.promise);
    edit(input(1), "tag"); const pending = submit(1); ws.selection = ["p2"]; ws.selection = ["p1"];
    gate.resolve(true); await pending; await submit(1);
    expect(ws.organizeSelection).toHaveBeenCalledTimes(2);
  });
  it("preserves a new organization draft in the next project visit", async () => {
    const gate = deferred<boolean>(); ws.organizeSelection.mockReturnValue(gate.promise);
    edit(input(1), "old"); const pending = submit(1); ws.projectId = "b"; await vue.nextTick();
    edit(input(1), "new"); gate.resolve(true); await pending; await submit(1);
    expect(ws.organizeSelection.mock.calls[1]![0]).toEqual({ addTags: ["new"] });
  });
  it("keeps fields after unsuccessful saves", async () => {
    ws.organizeSelection.mockResolvedValueOnce(false); edit(input(1), "retry"); await submit(1); await submit(1);
    expect(ws.organizeSelection.mock.calls.map(c => c[0])).toEqual([{ addTags: ["retry"] }, { addTags: ["retry"] }]);
  });
});
