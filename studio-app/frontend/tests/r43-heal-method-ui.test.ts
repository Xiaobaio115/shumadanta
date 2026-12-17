import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setImmediate } from "node:timers/promises";
import { parse, compileScript } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/client";
import { useEditor } from "../src/stores/editor";
import { useMasks } from "../src/stores/masks";
import { useEasyRepair } from "../src/stores/easy-repair";
import { useWorkspace } from "../src/stores/workspace";
import { useUi } from "../src/stores/ui";
import * as creative from "../src/domain/creative";
import * as repairDomain from "../src/domain/easy-repair";
import { clone, recipeHash } from "../src/domain/recipe";
import { photoFixture } from "./face-detection.fixture";
import type { Job } from "../src/api/types";

// Exercise real SFC render functions and change handlers against the actual
// editor/mask stores. Only the unrelated draft-action footer is stubbed.
const modules: Record<string, unknown> = {
  vue,
  "../stores/editor": { useEditor },
  "../stores/masks": { useMasks },
  "../stores/easy-repair": { useEasyRepair },
  "../domain/creative": creative,
  "../domain/easy-repair": repairDomain,
  "./DraftActions.vue": { default: { render: () => null } },
};
function compile(file: string): vue.Component {
  const source = readFileSync(
    fileURLToPath(new URL("../src/components/" + file, import.meta.url)),
    "utf8",
  );
  const script = compileScript(parse(source).descriptor, {
    id: file,
    inlineTemplate: true,
  });
  const code = ts.transpileModule(script.content, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const result = { exports: {} as { default: vue.Component } };
  new Function("require", "module", "exports", code)(
    (id: string) => {
      if (!(id in modules))
        throw new Error("Unexpected component dependency: " + id);
      return modules[id];
    },
    result,
    result.exports,
  );
  return result.exports.default;
}
const panels = [
  {
    name: "easy",
    component: compile("EasyRepair.vue"),
    testId: "repair-method",
  },
  {
    name: "professional",
    component: compile("LocalCreativeParams.vue"),
    testId: "heal-method",
  },
] as const;
class MemoryNode {
  children: MemoryNode[] = [];
  parent: MemoryNode | null = null;
  props: Record<string, any> = {};
  text = "";
  constructor(public type: string) {}
}
const renderer = vue.createRenderer<MemoryNode, MemoryNode>({
  createElement: (type) => new MemoryNode(type),
  createText: (text) => Object.assign(new MemoryNode("text"), { text }),
  createComment: () => new MemoryNode("comment"),
  setText: (node, text) => {
    node.text = text;
  },
  setElementText: (node, text) => {
    node.text = text;
    node.children = [];
  },
  patchProp: (node, key, _old, value) => {
    node.props[key] = value;
  },
  insert: (node, parent, anchor) => {
    if (node.parent)
      node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index < 0) parent.children.push(node);
    else parent.children.splice(index, 0, node);
  },
  remove: (node) => {
    if (node.parent)
      node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = null;
  },
  parentNode: (node) => node.parent,
  nextSibling: (node) =>
    node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
});
type Method =
  | "CLONE"
  | "TEXTURE_V1"
  | "BOUNDARY_V1"
  | "TEXTURE_V2"
  | "BOUNDARY_V2";
let pinia: ReturnType<typeof createPinia>,
  app: vue.App | undefined,
  root: MemoryNode;
let saved: Map<string, string>;
function all(node = root): MemoryNode[] {
  return [node, ...node.children.flatMap((child) => all(child))];
}
function select(testId: string) {
  return all().find((node) => node.props["data-testid"] === testId)!;
}
function options(node: MemoryNode) {
  return node.children
    .filter((child) => child.type === "option")
    .map((child) => ({ value: child.props.value, label: child.text }));
}
async function mount(panel: (typeof panels)[number], method: Method | null) {
  const fixture = photoFixture();
  if (method !== null) {
    const layer = repairDomain.newRepairLayer("saved-heal");
    layer.params.amount = 0.61;
    layer.params.sourceOffsetX = 0.2;
    layer.params.sourceOffsetY = -0.1;
    if (method === "CLONE") delete layer.params.method;
    else layer.params.method = method;
    fixture.revision.recipe.localAdjustments.push(layer);
  }
  vi.spyOn(api, "photo").mockResolvedValue(clone(fixture.photo));
  vi.spyOn(api, "revisions").mockResolvedValue({
    items: [clone(fixture.revision)],
  });
  useWorkspace().mode = panel.name === "easy" ? "creative" : "studio";
  const editor = useEditor();
  await editor.open("p1");
  expect(editor.canEdit).toBe(true);
  useMasks().selectedId = method === null ? "" : "saved-heal";
  app = renderer.createApp(panel.component);
  app.use(pinia);
  app.mount(root);
  await vue.nextTick();
  return editor;
}
async function persisted() {
  await recipeHash(useEditor().active!.draft);
  await setImmediate();
  return saved.has("tart:draft:p1")
    ? JSON.parse(saved.get("tart:draft:p1")!).recipe
    : null;
}
beforeEach(() => {
  vi.useFakeTimers();
  pinia = createPinia();
  setActivePinia(pinia);
  saved = new Map();
  root = new MemoryNode("root");
  app = undefined;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
    key: (index: number) => [...saved.keys()][index] ?? null,
    get length() {
      return saved.size;
    },
  });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  });
  useWorkspace().projectId = "project";
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(useUi(), "ask").mockResolvedValue("apply");
});
afterEach(async () => {
  app?.unmount();
  for (const doc of Object.values(useEditor().documents))
    if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate();
  disposePinia(pinia);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

for (const panel of panels)
  describe("R43 " + panel.name + " heal method UI", () => {
    it.each([
      "CLONE",
      "TEXTURE_V1",
      "BOUNDARY_V1",
      "TEXTURE_V2",
      "BOUNDARY_V2",
    ] as const)(
      "opens %s unchanged and only shows its matching legacy option",
      async (method) => {
        const editor = await mount(panel, method),
          before = clone(editor.active!.draft);
        const node = select(panel.testId),
          entries = options(node);
        expect(node.props.value).toBe(method);
        expect(
          entries
            .filter((entry) => !entry.value.endsWith("_V1"))
            .sort((a, b) => a.value.localeCompare(b.value)),
        ).toEqual([
          { value: "BOUNDARY_V2", label: "周边融合" },
          { value: "CLONE", label: "原样仿制" },
          { value: "TEXTURE_V2", label: "纹理融合" },
        ]);
        expect(entries.filter((entry) => entry.value.endsWith("_V1"))).toEqual(
          method.endsWith("_V1")
            ? [
                {
                  value: method,
                  label:
                    method === "BOUNDARY_V1"
                      ? "周边融合（旧版）"
                      : "纹理融合（旧版）",
                },
              ]
            : [],
        );
        expect(editor.active!.dirty).toBe(false);
        expect(editor.canUndoDraft).toBe(false);
        expect(editor.active!.draft).toEqual(editor.active!.base);
        expect(await persisted()).toBeNull();
        expect(editor.active!.draft).toEqual(before);
      },
    );

    it.each(["TEXTURE_V1", "BOUNDARY_V1"] as const)(
      "switches %s via the real select, persists V2/clone and restores legacy on undo",
      async (method) => {
        const editor = await mount(panel, method),
          before = clone(editor.active!.draft);
        const expected = clone(before),
          layer = expected.localAdjustments[0]!;
        if (layer.kind !== "LOCAL_HEAL") throw new Error("Missing heal layer");
        const states = [before];
        for (const value of ["BOUNDARY_V2", "TEXTURE_V2", "CLONE"] as const) {
          select(panel.testId).props.onChange({ target: { value } });
          await vue.nextTick();
          if (value === "CLONE") delete layer.params.method;
          else layer.params.method = value;
          expect(editor.active!.draft).toEqual(expected);
          expect(await persisted()).toEqual(expected);
          expect(select(panel.testId).props.value).toBe(value);
          expect(
            options(select(panel.testId)).some((option) =>
              option.value.endsWith("_V1"),
            ),
          ).toBe(false);
          states.push(clone(expected));
        }
        expect(
          Object.hasOwn(
            (editor.active!.draft.localAdjustments[0] as typeof layer).params,
            "method",
          ),
        ).toBe(false);
        for (let i = states.length - 2; i >= 0; i--) {
          editor.undoDraft();
          await vue.nextTick();
          expect(editor.active!.draft).toEqual(states[i]);
        }
        expect(select(panel.testId).props.value).toBe(method);
        expect(
          options(select(panel.testId)).filter((option) =>
            option.value.endsWith("_V1"),
          ),
        ).toHaveLength(1);
        expect(await persisted()).toBeNull();
        for (const state of states.slice(1)) {
          editor.redoDraft();
          await vue.nextTick();
          expect(editor.active!.draft).toEqual(state);
        }
        expect(await persisted()).toEqual(states.at(-1));
        select(panel.testId).props.onChange({
          target: { value: "BOUNDARY_V3" },
        });
        select(panel.testId).props.onChange({
          target: { value: "TEXTURE_V3" },
        });
        expect(editor.active!.draft).toEqual(states.at(-1));
      },
    );

    it("keeps precision controls in professional mode and simple tools in easy mode", async () => {
      await mount(panel, "BOUNDARY_V1");
      const controls = all().filter((node) => node.type === "input");
      expect(
        controls.find((node) => node.props["aria-label"] === "修补强度")?.props
          .type,
      ).toBe(panel.name === "easy" ? "range" : "number");
      for (const axis of ["x", "y"])
        expect(!!select("heal-offset-" + axis)).toBe(
          panel.name === "professional",
        );
      for (const action of ["repair-draw", "repair-sample", "repair-result"])
        expect(!!select(action)).toBe(panel.name === "easy");
    });
  });

it("creates a new easy repair with BOUNDARY_V2 through the existing button", async () => {
  const editor = await mount(panels[0], null);
  select("repair-new").props.onClick();
  await vue.nextTick();
  expect(useEasyRepair().selected!.params).toEqual({
    amount: 1,
    sourceOffsetX: 0,
    sourceOffsetY: 0,
    method: "BOUNDARY_V2",
  });
  expect(select("repair-method").props.value).toBe("BOUNDARY_V2");
  expect(options(select("repair-method"))).toHaveLength(3);
  const created = clone(editor.active!.draft);
  expect(await persisted()).toEqual(created);
  editor.undoDraft();
  expect(editor.active!.draft.localAdjustments).toEqual([]);
  editor.redoDraft();
  expect(editor.active!.draft).toEqual(created);
});
