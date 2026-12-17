import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parse, compileScript } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, artifactUrl } from "../src/api/client";
import type { Job, Recipe } from "../src/api/types";
import { useEditor } from "../src/stores/editor";
import { useAssistant } from "../src/stores/assistant";
import { useWorkspace } from "../src/stores/workspace";
import { useTasks, stateLabel, isTerminal } from "../src/stores/tasks";
import { assistantPlans } from "../src/domain/assistant";
import { jobFailureReason } from "../src/domain/export-batches";
import { cullingFailure, cullingStage } from "../src/domain/culling";
import { createOverlay } from "../src/domain/creative";
import { clone, recipeHash } from "../src/domain/recipe";
import { photoFixture, previewJob } from "./r7.fixture";

// Bounded source/component test, NOT HTTP or frozen-build end-to-end coverage.
// Real Worker render -> explicit Job injection -> real Pinia stores/SFC render.
// No browser, service, output image, system-font mutation or Python bytecode writes.
const python = fileURLToPath(new URL("../../.venv/Scripts/python.exe", import.meta.url));
const worker = fileURLToPath(new URL("../../worker/", import.meta.url));
const workerProbe = String.raw`
import json, sys
from unittest.mock import patch, Mock
import numpy as np
from PIL import Image
from studio_worker import imaging, creative
from studio_worker.errors import WorkerError
payload = json.load(sys.stdin)
stages = []
probe = {"returnedImage": False, "detailCompleted": False, "pixelsChangedBeforeOverlay": False}
y, x = np.indices((32, 48))
pixels = np.stack(((x * 5) % 256, (y * 7) % 256, ((x + y) * 3) % 256), axis=-1).astype(np.uint8)
source = Image.fromarray(pixels)
original_detail = creative.apply_detail
def detail(*args, **kwargs):
    result = original_detail(*args, **kwargs)
    probe["detailCompleted"] = True
    probe["pixelsChangedBeforeOverlay"] = not np.array_equal(np.asarray(result), pixels)
    return result
# Patch only creative's Path binding/font loader in this child process.
# No real font path is deleted, modified or required for this probe.
font_path = Mock()
font_path.is_file.return_value = payload["fault"] != "missing"
with patch.object(creative, "Path", return_value=font_path), \
     patch.object(creative.ImageFont, "truetype", side_effect=OSError("R59 injected unreadable font")) as loader, \
     patch.object(creative, "apply_detail", side_effect=detail):
    try:
        imaging.render(imaging.Decoded(source, {"width": 48, "height": 32}), payload["recipe"],
                       lambda stage, value: stages.append(stage))
        probe["returnedImage"] = True
    except WorkerError as error:
        probe["errorCode"] = error.code
    probe["fontLoaderCalls"] = loader.call_count
probe["stages"] = stages
print(json.dumps(probe))
`;
function renderFontFailure(recipe: Recipe, fault: "missing" | "unreadable") {
  const result = spawnSync(python, ["-B", "-c", workerProbe], {
    cwd: worker, input: JSON.stringify({ recipe, fault }), encoding: "utf8",
    timeout: 20_000, windowsHide: true,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
  });
  expect(result.error, result.stderr).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as {
    returnedImage: boolean; detailCompleted: boolean; pixelsChangedBeforeOverlay: boolean;
    errorCode: string; fontLoaderCalls: number; stages: string[];
  };
}
// Existing repository pattern: compile real SFCs, render without a browser DOM.
// Stub unrelated children, Modal shell and browser-only select directive.
const empty = { default: { render: () => null } };
const modules: Record<string, unknown> = {
  vue: { ...vue, vModelSelect: {} },
  "../stores/workspace": { useWorkspace }, "../stores/tasks": { useTasks, stateLabel, isTerminal },
  "../stores/editor": { useEditor }, "../stores/assistant": { useAssistant },
  "../domain/assistant": { assistantPlans }, "../domain/export-batches": { jobFailureReason },
  "../domain/culling": { cullingFailure, cullingStage }, "../api/client": { artifactUrl },
  "./DraftActions.vue": empty, "./Icon.vue": empty, "./ExportBatchPanel.vue": empty,
  "./Modal.vue": { default: vue.defineComponent({ setup: (_props, { slots }) => () => vue.h("div", slots.default?.()) }) },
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
const AssistantPanel = compile("AssistantPanel.vue"), TaskCenter = compile("TaskCenter.vue");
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
function all(node: MemoryNode): MemoryNode[] { return [node, ...node.children.flatMap(all)]; }
function text(node: MemoryNode): string { return node.text + node.children.map(text).join(""); }
function select(root: MemoryNode, id: string) {
  const found = all(root).find(node => node.props["data-testid"] === id);
  expect(found, id).toBeDefined(); return found!;
}
let pinia: ReturnType<typeof createPinia>, apps: vue.App[], saved: Map<string, string>;
function mount(component: vue.Component) {
  const root = new MemoryNode("root"), app = renderer.createApp(component);
  app.use(pinia); app.mount(root); apps.push(app); return root;
}
function documentSnapshot() {
  const editor = useEditor();
  return { document: clone(editor.active!), canUndo: editor.canUndoDraft, canRedo: editor.canRedoDraft,
    draftStorage: [...saved].filter(([key]) => key.startsWith("tart:draft:")) };
}
beforeEach(async () => {
  pinia = createPinia(); setActivePinia(pinia); apps = []; saved = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected HTTP in bounded R59 test")));
  useWorkspace().projectId = "project";
  const photo = photoFixture();
  const textOverlay = createOverlay();
  if (textOverlay.kind !== "TEXT") throw new Error("Expected TEXT fixture");
  photo.currentRevision!.recipe.overlays = [{ ...textOverlay, id: "r59-text", text: "R59 字体" }];
  vi.spyOn(api, "photo").mockResolvedValue(clone(photo));
  vi.spyOn(api, "revisions").mockResolvedValue({ items: [clone(photo.currentRevision!)] });
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(api, "save").mockRejectedValue(new Error("Unexpected formal save"));
  vi.spyOn(api, "preview").mockImplementation(async (_id, revisionId, previewQuality = "EXACT") => ({
    jobId: "r59-saved-preview", revisionId, renderKey: "r59-saved", previewQuality,
  }));
  let serial = 0;
  vi.spyOn(api, "draft").mockImplementation(async (_id, _v, revisionId, _recipe, draftHash, _signal, previewQuality = "EXACT") => ({
    jobId: "r59-candidate-" + ++serial, revisionId, draftHash, renderKey: "r59-render-" + serial, previewQuality,
  }));
  await useEditor().open("p1"); expect(useEditor().canEdit).toBe(true);
});
afterEach(async () => {
  try {
    for (const doc of Object.values(useEditor().documents)) if (doc.generation) {
      const hash = await recipeHash(doc.draft);
      await vi.waitFor(() => expect(doc.hash).toBe(hash));
    }
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    apps.forEach(app => app.unmount()); disposePinia(pinia);
    vi.restoreAllMocks(); vi.unstubAllGlobals();
  }
});

describe("R59 bounded error propagation", () => {
  it.each(["missing", "unreadable"] as const)(
    "%s font: late Worker failure is visible and rejects the whole assistant candidate without draft writes",
    async fault => {
      const editor = useEditor(), assistant = useAssistant(), tasks = useTasks();
      const panel = mount(AssistantPanel), center = mount(TaskCenter), before = documentSnapshot();
      const update = vi.spyOn(editor, "update");
      await select(panel, "assistant-generate").props.onClick(); await vue.nextTick();
      const candidate = assistant.candidate!;
      expect(api.draft).toHaveBeenCalledTimes(1);
      expect(vi.mocked(api.draft).mock.calls[0][3]).toEqual(candidate.recipe);
      expect(candidate.recipe.overlays).toEqual(before.document.draft.overlays);
      expect(candidate.recipe).not.toEqual(before.document.draft);
      expect(documentSnapshot()).toEqual(before);
      const probe = renderFontFailure(clone(candidate.recipe), fault);
      expect(probe.errorCode).toBe("SYSTEM_FONT_UNAVAILABLE");
      expect(probe.returnedImage).toBe(false);
      expect(probe.detailCompleted).toBe(true);
      expect(probe.pixelsChangedBeforeOverlay).toBe(true);
      expect(probe.stages).toContain("COLOR"); expect(probe.stages).toContain("FRAMING");
      expect(probe.fontLoaderCalls).toBe(fault === "missing" ? 0 : 1);
      const job: Job = { ...previewJob(candidate.ticket!), state: "FAILED", progress: .75,
        stage: "FRAMING", artifacts: [], errorCode: probe.errorCode,
        errorDetails: { message: "R59-private-worker-details", path: "C:/private/r59-font.ttf" } };
      // Explicit transport substitution; retain exact ticket/hash/revision identity.
      tasks.set(job); await vue.nextTick();
      expect(candidate.state).toBe("failed");
      expect(select(panel, "assistant-status").props.role).toBe("status");
      const message = text(select(panel, "assistant-status"));
      expect(message).toContain("系统字体（微软雅黑）缺失或无法读取");
      expect(message).toContain("关闭文字图层");
      expect(message).toContain("修复系统字体后重试");
      expect(message).toContain("候选未写入草稿");
      expect(message).toContain("重新生成");
      const steps = all(panel).filter(node => node.props["data-testid"] === "assistant-step");
      expect(steps).toHaveLength(candidate.steps.length); expect(steps.length).toBeGreaterThan(1);
      expect(steps.every(node => text(node).includes("预览失败"))).toBe(true);
      expect(all(panel).some(node => node.props["data-testid"] === "assistant-preview")).toBe(false);
      expect(text(center)).toContain("系统字体（微软雅黑）缺失或无法读取");
      expect(text(center)).toContain("关闭文字图层");
      expect(text(center)).toContain("修复系统字体后重试");
      expect(all(center).some(node => node.type === "button" && text(node) === "重试")).toBe(true);
      expect(text(panel) + text(center)).not.toContain("R59-private-worker-details");
      expect(text(panel) + text(center)).not.toContain("C:/private/");
      expect(select(panel, "assistant-apply").props.disabled).toBe(true);
      expect(assistant.canApply).toBe(false);
      expect(await assistant.apply()).toBe(false);
      expect(documentSnapshot()).toEqual(before);
      expect(update).not.toHaveBeenCalled(); expect(api.save).not.toHaveBeenCalled();
      expect(api.photo).toHaveBeenCalledTimes(1);
    }, 30_000,
  );
  it.each([
    { label: "unknown error", state: "FAILED" as const, errorCode: "R59_UNKNOWN_FAILURE", expected: "处理失败（R59_UNKNOWN_FAILURE），可重试此照片。" },
    { label: "missing error code", state: "FAILED" as const, errorCode: undefined, expected: "处理失败，服务未提供具体原因。请重试。" },
    { label: "cancelled candidate", state: "CANCELLED" as const, errorCode: undefined, expected: "候选预览未完成，请重新生成。" },
  ])("$label preserves identity filtering, safe feedback and draft isolation", async ({ state, errorCode, expected }) => {
    const editor = useEditor(), assistant = useAssistant(), tasks = useTasks();
    const panel = mount(AssistantPanel), before = documentSnapshot();
    const update = vi.spyOn(editor, "update");
    await select(panel, "assistant-generate").props.onClick();
    const candidate = assistant.candidate!, queuedMessage = candidate.message;
    const job: Job = { ...previewJob(candidate.ticket!), state, artifacts: [], errorCode,
      errorDetails: { message: "R59-private-worker-details", path: "C:/private/r59-font.ttf" } };
    tasks.set({ ...job, request: { ...job.request, draftHash: "wrong-candidate-hash" } });
    await vue.nextTick();
    expect(candidate.state).toBe("queued");
    expect(text(select(panel, "assistant-status"))).toBe(queuedMessage);
    tasks.set(job); await vue.nextTick();
    const message = text(select(panel, "assistant-status"));
    expect(message).toContain(expected);
    if (state === "FAILED") {
      expect(message).toContain("候选未写入草稿");
      expect(message).toContain("重新生成");
    }
    expect(message).not.toContain("R59-private-worker-details");
    expect(message).not.toContain("C:/private/");
    expect(candidate.state).toBe("failed");
    expect(select(panel, "assistant-apply").props.disabled).toBe(true);
    expect(await assistant.apply()).toBe(false);
    expect(documentSnapshot()).toEqual(before);
    expect(update).not.toHaveBeenCalled(); expect(api.save).not.toHaveBeenCalled();
  });

  it("successful preview control applies one complete recipe only on confirmation and one undo restores it", async () => {
    const editor = useEditor(), assistant = useAssistant(), tasks = useTasks();
    const panel = mount(AssistantPanel), before = documentSnapshot(), update = vi.spyOn(editor, "update");
    await select(panel, "assistant-generate").props.onClick();
    const candidate = assistant.candidate!;
    // Success is a control Job fixture, not a claim of actual image rendering.
    tasks.set(previewJob(candidate.ticket!)); await vue.nextTick();
    expect(documentSnapshot()).toEqual(before); expect(assistant.canApply).toBe(true);
    expect(select(panel, "assistant-apply").props.disabled).toBe(false);
    expect(select(panel, "assistant-preview").props.src).toBeTruthy();
    expect(await select(panel, "assistant-apply").props.onClick()).toBe(true);
    expect(update).toHaveBeenCalledTimes(1); expect(editor.active!.draft).toEqual(candidate.recipe);
    const appliedHash = await recipeHash(editor.active!.draft);
    await vi.waitFor(() => expect(editor.active!.hash).toBe(appliedHash));
    expect(editor.canUndoDraft).toBe(true); editor.undoDraft();
    expect(editor.active!.draft).toEqual(before.document.draft); expect(editor.canUndoDraft).toBe(false);
    expect(editor.active!.basisId).toBe(before.document.basisId);
    expect(editor.active!.history).toEqual(before.document.history);
    expect(api.save).not.toHaveBeenCalled();
  });
});
