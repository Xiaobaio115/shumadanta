import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse, compileScript } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ws = vue.reactive({ projectId: "a", mode: "studio", currentProject: { name: "A" },
  connected: true, health: { workerOnline: true }, photoCache: {}, importResults: [],
  create: vi.fn(), importFiles: vi.fn(), projectGuard: vi.fn() });
let visit = 0;
vue.watch(() => ws.projectId, () => visit++, { flush: "sync" });
const router = { push: vi.fn() };
const closed = vi.fn();
const source = readFileSync(fileURLToPath(new URL("../src/components/ImportDialog.vue", import.meta.url)), "utf8")
  .replaceAll("import.meta.env.BASE_URL", JSON.stringify("/"));
const compiled = compileScript(parse(source).descriptor, { id: "import-dialog", inlineTemplate: true,
  templateOptions: { compilerOptions: { hoistStatic: false } } });
const code = ts.transpileModule(compiled.content, { compilerOptions: { module: ts.ModuleKind.CommonJS,
  target: ts.ScriptTarget.ES2022 } }).outputText;
const modules: Record<string, unknown> = { vue: { ...vue, vModelText: {} },
  "vue-router": { useRouter: () => router }, "../stores/workspace": { useWorkspace: () => ws },
  "./Icon.vue": { default: { render: () => null } },
  "./Modal.vue": { default: { setup(_p: unknown, { slots }: any) { return () => vue.h("section", slots.default()); } } } };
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

let files: File[];
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
function mount(props = {}) { root = new MemoryNode("root"); app = renderer.createApp(component.exports.default,
  { initialFiles: files, onClose: closed, ...props }); app.mount(root); }
function upload() { return all().find(n => n.type === "button" && n.props.class === "primary")!.props.onClick(); }
function close() { return all().find(n => n.type === "button")!.props.onClick(); }
function message() { return all().map(n => n.text).join(" "); }
function group() { return all().filter(n => n.type === "input").at(-1)!; }
const result = { importGroupId: "g", photoIds: ["p"], ingestJobIds: [], rejected: [] };
beforeEach(() => {
  vi.resetAllMocks(); ws.projectId = "a"; ws.importResults = []; visit = 0;
  ws.projectGuard.mockImplementation(() => { const saved = visit, project = ws.projectId; return () => saved === visit && project === ws.projectId; });
  ws.importFiles.mockResolvedValue(result); files = [new File(["photo"], "source.png")];
});
afterEach(() => { app?.unmount(); vi.unstubAllGlobals(); });

describe("import dialog destination and retry", () => {
  it("opens an accepted photo in the original current project", async () => {
    mount(); await upload(); await vue.nextTick(); await close();
    expect(router.push).toHaveBeenCalledWith({ name: "studio", params: { projectId: "a" }, query: { photoId: "p" } });
  });
  it("does not navigate to an old imported photo in a new project", async () => {
    const gate = deferred<typeof result>(); ws.importFiles.mockReturnValue(gate.promise); mount();
    const importing = upload(); ws.projectId = "b"; gate.resolve(result); await importing; await vue.nextTick(); await close();
    expect(router.push).not.toHaveBeenCalled(); expect(closed).toHaveBeenCalled();
  });
  it("invalidates a completed dialog after leaving and returning to the same project", async () => {
    mount(); await upload(); ws.projectId = "b"; ws.projectId = "a"; await vue.nextTick(); await close();
    expect(router.push).not.toHaveBeenCalled();
  });
  it("does not submit in a new project from an old dialog", async () => {
    mount(); ws.projectId = "b"; await upload(); await vue.nextTick();
    expect(ws.importFiles).not.toHaveBeenCalled(); expect(message()).toContain("项目已切换");
  });
  it("stops sample download completion from importing into the next project", async () => {
    const gate = deferred<Response>(); vi.stubGlobal("fetch", vi.fn().mockReturnValue(gate.promise)); mount({ sample: "coffee.png", initialFiles: [] });
    const importing = upload(); ws.projectId = "b"; gate.resolve(new Response(new Blob(["sample"]))); await importing;
    expect(ws.importFiles).not.toHaveBeenCalled();
  });
  it("does not submit sample files after the dialog unmounts", async () => {
    const gate = deferred<Response>(); vi.stubGlobal("fetch", vi.fn().mockReturnValue(gate.promise)); mount({ sample: "coffee.png", initialFiles: [] });
    const importing = upload(); app.unmount(); gate.resolve(new Response(new Blob(["sample"]))); await importing;
    expect(ws.importFiles).not.toHaveBeenCalled();
  });
  it("uses a newly created project for its own import", async () => {
    ws.create.mockImplementation(async () => { ws.projectId = "created"; return { id: "created" }; }); mount({ newProject: true });
    await upload(); await vue.nextTick(); await close(); expect(ws.importFiles).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith({ name: "studio", params: { projectId: "created" }, query: { photoId: "p" } });
  });
  it("does not upload to a different project when creation returns late", async () => {
    const gate = deferred<{ id: string }>(); ws.create.mockReturnValue(gate.promise); mount({ newProject: true });
    const importing = upload(); ws.projectId = "b"; gate.resolve({ id: "created" }); await importing;
    expect(ws.importFiles).not.toHaveBeenCalled();
  });
  it("freezes the group after an uncertain upload and retries the same batch", async () => {
    ws.importFiles.mockRejectedValueOnce(new Error("response lost")).mockResolvedValue(result); mount();
    group().props["onUpdate:modelValue"]("first"); await upload(); await vue.nextTick();
    expect(group().props.disabled).toBe(true); expect(message()).toContain("避免因响应丢失而重复导入");
    await upload(); expect(ws.importFiles.mock.calls).toEqual([[files, "first", false], [files, "first", true]]);
  });
  it("permits a fresh batch after explicitly selecting different files", async () => {
    ws.importFiles.mockRejectedValueOnce(new Error("response lost")).mockResolvedValue(result); mount();
    await upload(); await vue.nextTick(); const next = [new File(["new"], "new.png")];
    all().find(n => n.type === "input" && n.props.type === "file")!.props.onChange({ target: { files: next } });
    await vue.nextTick(); expect(group().props.disabled).toBe(false); await upload();
    expect(ws.importFiles.mock.calls[1]).toEqual([next, "本次导入", false]);
  });
});
