import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setImmediate } from "node:timers/promises";
import { compileScript, parse } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as client from "../src/api/client";
import type { BackgroundSource, Capabilities, ImportResult, Job } from "../src/api/types";
import { clone, recipeHash } from "../src/domain/recipe";
import * as validation from "../src/domain/mask-validation";
import * as hair from "../src/domain/hair-makeup";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import * as maskStore from "../src/stores/masks";
import { useImageBackground } from "../src/stores/image-background";
import { useUi } from "../src/stores/ui";
import { photoFixture } from "./face-detection.fixture";

// Compile the actual picker and both callers against the real stores. The
// memory host omits the native select DOM directive; its generated model-update
// callback is invoked before change, in the same order as the native directive.
const modules: Record<string, unknown> = {
  vue: { ...vue, vModelSelect: {} }, "../api/client": client,
  "../stores/editor": { useEditor }, "../stores/workspace": { useWorkspace },
  "../stores/masks": maskStore, "../stores/image-background": { useImageBackground },
  "../domain/mask-validation": validation, "../domain/hair-makeup": hair,
  "./DraftActions.vue": { default: () => null }, "./Icon.vue": { default: () => null },
};
function compile(file: string): vue.Component {
  const source = readFileSync(fileURLToPath(new URL("../src/components/" + file, import.meta.url)), "utf8");
  const script = compileScript(parse(source).descriptor, { id: file, inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const result = { exports: {} as { default: vue.Component } };
  new Function("require", "module", "exports", code)((id: string) => {
    if (!(id in modules)) throw new Error("Unexpected component dependency: " + id);
    return modules[id];
  }, result, result.exports);
  return result.exports.default;
}
modules["./ImageBackgroundPicker.vue"] = { default: compile("ImageBackgroundPicker.vue") };
const pro = compile("BackgroundControls.vue"), easy = compile("EasyBackground.vue");
class MemoryNode {
  children: MemoryNode[] = []; parent: MemoryNode | null = null;
  props: Record<string, any> = {}; text = "";
  constructor(public type: string) {}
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
    const at = anchor ? parent.children.indexOf(anchor) : -1;
    if (at < 0) parent.children.push(node); else parent.children.splice(at, 0, node);
  },
  remove: node => {
    if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = null;
  },
  parentNode: node => node.parent,
  nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
});
const source: BackgroundSource = { photoId: "bg", blobId: "blob", displayName: "海边.png", thumbnailArtifactId: "thumb" };
let pinia: ReturnType<typeof createPinia>, app: vue.App | undefined, root: MemoryNode;
let first: string, second: string;
function all(node = root): MemoryNode[] { return [node, ...node.children.flatMap(child => all(child))]; }
function control(label: string) {
  const node = all().find(n => n.props["aria-label"] === label);
  if (!node) throw new Error("Missing control: " + label);
  return node;
}
async function mount(component: vue.Component) {
  app = renderer.createApp(component); app.use(pinia); app.mount(root);
  await setImmediate(); await vue.nextTick();
}
async function chooseForeground(id: string) {
  const select = control("背景保留区域");
  select.props["onUpdate:modelValue"](id); select.props.onChange({ target: { value: id } });
  await vue.nextTick();
}
async function chooseImage() {
  const button = control("使用背景：海边.png"); expect(button.props.disabled).toBe(false);
  button.props.onClick(); await vue.nextTick();
}
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  app = undefined; root = new MemoryNode("root");
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
  const ws = useWorkspace(); ws.projectId = "project"; ws.mode = "studio";
  ws.capabilities = { tools: [{ toolId: "IMAGE_BACKGROUND", availability: "READY" }] } as Capabilities;
  vi.spyOn(client.api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(client.api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(client.api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(client.api, "backgroundSources").mockResolvedValue({ items: [source] });
  vi.spyOn(useUi(), "ask").mockResolvedValue("apply");
  await useEditor().open("p1");
  const masks = maskStore.useMasks();
  masks.add("RADIAL"); first = masks.selectedId;
  masks.add("LINEAR"); second = masks.selectedId;
});
afterEach(async () => {
  app?.unmount();
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
describe("r43 rendered IMAGE background controls", () => {
  it("uses the pro foreground choice independently of the selected mask and preserves it while focusing", async () => {
    await mount(pro); await chooseForeground(first);
    expect(maskStore.useMasks().selectedId).toBe(second);
    const editor = useEditor(), layers = clone(editor.active!.draft.localAdjustments);
    await chooseImage();
    expect(editor.active!.draft.background).toEqual({ mode: "IMAGE", foregroundMaskId: first,
      backgroundBlobId: "blob", positionX: .5, positionY: .5 });
    control("背景水平焦点").props.onInput({ target: { valueAsNumber: .83 } });
    await vue.nextTick();
    control("背景垂直焦点").props.onInput({ target: { valueAsNumber: .21 } });
    await vue.nextTick();
    expect(editor.active!.draft.background).toMatchObject({ foregroundMaskId: first, positionX: .83, positionY: .21 });
    await chooseForeground(second);
    expect(editor.active!.draft.background).toMatchObject({ foregroundMaskId: second, backgroundBlobId: "blob", positionX: .83, positionY: .21 });
    editor.undoDraft(); await vue.nextTick();
    expect(editor.active!.draft.background.foregroundMaskId).toBe(first);
    editor.redoDraft(); await vue.nextTick();
    expect(editor.active!.draft.background.foregroundMaskId).toBe(second);
    expect(editor.active!.draft.localAdjustments).toEqual(layers);
  });
  it("switches IMAGE to transparent with no image fields and restores the focused image on undo", async () => {
    await mount(pro); await chooseImage();
    control("背景水平焦点").props.onInput({ target: { valueAsNumber: .9 } });
    await vue.nextTick();
    const editor = useEditor(), image = clone(editor.active!.draft.background);
    control("背景模式").props.onChange({ target: { value: "TRANSPARENT" } });
    await vue.nextTick();
    expect(editor.active!.draft.background).toEqual({ mode: "TRANSPARENT", foregroundMaskId: second, backgroundBlobId: null });
    expect(all().some(n => n.props["aria-label"] === "背景水平焦点")).toBe(false);
    expect(control("使用背景：海边.png").props["aria-pressed"]).toBe(false);
    editor.undoDraft(); await vue.nextTick();
    expect(editor.active!.draft.background).toEqual(image);
    expect(control("背景水平焦点").props.value).toBe(.9);
  });
  it("easy mode selects the whole subject, hides focus and only recenters on explicit selection", async () => {
    const masks = maskStore.useMasks(), subject = masks.addSubject();
    masks.select(first);
    const background = useImageBackground(); await background.refresh();
    background.select(source, subject); background.position("positionX", .8);
    const editor = useEditor(), before = clone(editor.active!.draft);
    await mount(easy);
    expect(editor.active!.draft).toEqual(before);
    expect(all().some(n => n.props.type === "range")).toBe(false);
    await chooseImage();
    expect(editor.active!.draft.background).toEqual({ mode: "IMAGE", foregroundMaskId: subject,
      backgroundBlobId: "blob", positionX: .5, positionY: .5 });
    const transparent = all().find(n => n.type === "button" && n.text === "透明")!;
    transparent.props.onClick(); await vue.nextTick();
    expect(editor.active!.draft.background).toEqual({ mode: "TRANSPARENT", foregroundMaskId: subject, backgroundBlobId: null });
  });
  it("a pro foreground change in KEEP cancels the picker upload even though selected mask and draft do not change", async () => {
    await mount(pro); await chooseForeground(first);
    const editor = useEditor(), draft = editor.active!.draft, selected = maskStore.useMasks().selectedId;
    let resolve!: (result: ImportResult) => void;
    vi.spyOn(useWorkspace(), "importFiles").mockReturnValue(new Promise(done => { resolve = done; }));
    const background = useImageBackground();
    const pending = background.importFile(new File(["x"], "海边.png"), first);
    expect(background.importing).toBe(true);
    await chooseForeground(second);
    expect(editor.active!.draft).toBe(draft); expect(maskStore.useMasks().selectedId).toBe(selected);
    expect(background.importing).toBe(false);
    resolve({ photoIds: ["bg"], rejected: [] } as unknown as ImportResult); await pending;
    expect(editor.active!.draft.background.mode).toBe("KEEP");
  });
  it.each(["unavailable", "busy"] as const)("disables IMAGE and focus controls when %s", async reason => {
    await mount(pro); await chooseImage();
    if (reason === "unavailable") useWorkspace().capabilities = null;
    else useEditor().active!.busy = true;
    await vue.nextTick();
    for (const label of ["使用背景：海边.png", "导入背景图片", "背景水平焦点", "背景垂直焦点"])
      expect(control(label).props.disabled).toBe(true);
  });
});
