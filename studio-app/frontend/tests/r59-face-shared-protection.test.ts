import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import { faceDetectionApi } from "../src/api/face-detection";
import type { Job, LocalRetouch } from "../src/api/types";
import { useFaceDetection } from "../src/stores/face-detection";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { clone, defaultRetouch, recipeHash } from "../src/domain/recipe";
import { faceRetouchLayer } from "../src/domain/face-detection";
import { detection, faceJob, photoFixture } from "./face-detection.fixture";

let pinia: ReturnType<typeof createPinia>;
function overlappingDetection() {
  const result = detection(), neighbor = result.faces[1]!;
  neighbor.x -= .30; neighbor.y -= .24;
  neighbor.landmarks = neighbor.landmarks.map(([x, y]) => [x - .30, y - .24]);
  return result;
}
function capability(availability: string | null) {
  const ws = useWorkspace();
  ws.capabilities!.tools = ws.capabilities!.tools.filter(t => t.toolId !== "SHARED_FACE_PROTECTION");
  if (availability !== null) ws.capabilities!.tools.push({
    toolId: "SHARED_FACE_PROTECTION", availability, implementationState: "IMPLEMENTED", reason: "",
  });
}
async function selected(ids = ["face-1", "face-2"]) {
  const state = useFaceDetection();
  await state.start(); state.previewReady = true;
  for (const id of ids) state.toggle(id);
  return state;
}
function layers() { return useEditor().active!.draft.localAdjustments as LocalRetouch[]; }

beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k),
  });
  const ws = useWorkspace(); ws.projectId = "project";
  ws.capabilities = { tools: ["FACE_PROTECTION", "FACE_DETECT"].map(toolId => ({
    toolId, availability: "READY", implementationState: "IMPLEMENTED", reason: "",
  })), worker: {} };
  capability("READY");
  vi.spyOn(api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(api, "draft").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "FAST" });
  vi.spyOn(api, "preview").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "EXACT" });
  vi.spyOn(faceDetectionApi, "latest").mockResolvedValue(null);
  vi.spyOn(faceDetectionApi, "create").mockResolvedValue({ ...faceJob(), detection: overlappingDetection() });
  await useEditor().open("p1");
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

describe("R59 professional multi-face shared protection", () => {
  it("opts every overlapping new face into shared protection in one undoable edit", async () => {
    const editor = useEditor(), before = clone(editor.active!.draft), state = await selected();
    expect(state.canCreate).toBe(true);
    expect(state.createSelections()).toBe(true);
    expect(layers()).toHaveLength(2);
    const expected = overlappingDetection().faces.map(faceRetouchLayer);
    for (const [i, layer] of layers().entries()) {
      expect(layer.mask).toEqual(expected[i]!.mask);
      expect(layer.params).toEqual({ ...defaultRetouch(), sharedProtection: { version: 1, enabled: true } });
    }
    const created = clone(editor.active!.draft);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before); expect(editor.canUndoDraft).toBe(false);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(created);
  });

  it.each([null, "UNAVAILABLE", "DISABLED"])("retains legacy creation when capability is %s", async availability => {
    capability(availability);
    const state = await selected();
    expect(state.canCreate).toBe(true); expect(state.createSelections()).toBe(true);
    expect(layers()).toHaveLength(2);
    expect(layers().every(layer => !Object.hasOwn(layer.params, "sharedProtection"))).toBe(true);
    expect(layers().map(layer => layer.params)).toEqual([defaultRetouch(), defaultRetouch()]);
  });

  it("reads capability again at confirmation after it becomes unavailable", async () => {
    const state = await selected(); expect(state.sharedProtectionAvailable).toBe(true);
    capability("UNAVAILABLE");
    expect(state.createSelections()).toBe(true);
    expect(layers().every(layer => !Object.hasOwn(layer.params, "sharedProtection"))).toBe(true);
  });

  it("uses capability that becomes ready after candidates were selected", async () => {
    capability(null); const state = await selected(); capability("READY");
    expect(state.createSelections()).toBe(true);
    expect(layers().map(layer => layer.params.sharedProtection)).toEqual([
      { version: 1, enabled: true }, { version: 1, enabled: true },
    ]);
  });

  it("does not rewrite old layers or their explicitly disabled shared protection", async () => {
    const editor = useEditor(), legacy = overlappingDetection().faces.map(faceRetouchLayer);
    legacy[1]!.params.sharedProtection = { version: 1, enabled: false };
    expect(editor.update(recipe => { recipe.localAdjustments.push(...legacy); })).toBe(true);
    const before = clone(editor.active!.draft), state = await selected();
    expect(state.createSelections()).toBe(true);
    expect(layers().slice(0, 2)).toEqual(before.localAdjustments);
    expect(layers().slice(2).map(layer => layer.params.sharedProtection?.enabled)).toEqual([true, true]);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    editor.redoDraft(); expect(layers().slice(0, 2)).toEqual(before.localAdjustments);
  });

  it("arms the first receiver without changing any other retouch setting", async () => {
    const state = await selected(["face-1"]);
    expect(state.createSelections()).toBe(true);
    expect(layers()).toHaveLength(1); expect(layers()[0]!.params).toEqual({ ...defaultRetouch(), sharedProtection: { version: 1, enabled: true } });
  });
});

describe("R72 incremental face protection", () => {
  it.each(["face-1", "face-2"])("automatically protects both faces when adding after %s, without a separate edit", async first => {
    const editor = useEditor(), state = await selected([first]);
    expect(state.createSelections()).toBe(true);
    const before = clone(layers());
    expect(state.protectAllFaces()).toBe(false);
    state.toggle(first === "face-1" ? "face-2" : "face-1"); state.previewReady = true;
    expect(state.createSelections()).toBe(true);
    const pair = clone(layers());
    expect(pair[0]).toEqual(before[0]);
    expect(pair[1]!.params.sharedProtection?.enabled).toBe(true);
    expect(state.unsharedFaces).toHaveLength(0);
    expect(pair[0]!.params.sharedProtection?.enabled).toBe(true);
    expect(state.protectAllFaces()).toBe(false);
    editor.undoDraft(); expect(layers()).toEqual(before);
    editor.redoDraft(); expect(layers()).toEqual(pair);
  });
  it.each(["off", "inverted", "zero", "protection", "features"])("ignores ineffective donor: %s", async reason => {
    const old = faceRetouchLayer(overlappingDetection().faces[0]!);
    if (old.mask.kind !== "PROTECTED_RADIAL") throw Error("missing face mask");
    if (reason === "off") old.enabled = false;
    if (reason === "inverted") old.mask.inverted = true;
    if (reason === "zero") old.params.amount = 0;
    if (reason === "protection") old.mask.protection = 0;
    if (reason === "features") old.mask.features.forEach(f => f.enabled = false);
    useEditor().update(r => { r.localAdjustments.push(old); });
    const state = await selected(["face-2"]);
    expect(state.createSelections()).toBe(true);
    expect(layers()[0]).toEqual(old); expect(layers()[1]!.params.sharedProtection?.enabled).toBe(true);
    expect(state.protectedFaces).toHaveLength(1); expect(state.protectAllFaces()).toBe(false);
  });
  it("checks service and studio mode again before enabling mutual protection", async () => {
    const old = faceRetouchLayer(overlappingDetection().faces[0]!);
    old.params.sharedProtection = {version:1,enabled:false};
    useEditor().update(r => { r.localAdjustments.push(old); });
    const state = await selected(["face-2"]); capability(null);
    expect(state.createSelections()).toBe(true); const pair = clone(layers());
    expect(pair[1]!.params).toEqual(defaultRetouch()); expect(state.protectAllFaces()).toBe(false);
    capability("READY"); useWorkspace().mode = "creative"; expect(state.protectAllFaces()).toBe(false);
    expect(layers()).toEqual(pair); useWorkspace().mode = "studio"; expect(state.protectAllFaces()).toBe(true);
    useEditor().undoDraft(); expect(layers()).toEqual(pair);
  });
});

describe("R74 new face defaults", () => {
  it.each(["missing", "false"])("keeps an old or opted-out receiver (%s) until explicit bulk opt-in", async kind => {
    const editor = useEditor(), first = faceRetouchLayer(overlappingDetection().faces[0]!);
    if (kind === "false") first.params.sharedProtection = { version: 1, enabled: false };
    editor.update(r => { r.localAdjustments.push(first); });
    const state = await selected(["face-2"]);
    expect(state.createSelections()).toBe(true);
    const pair = clone(layers());
    expect(pair[0]).toEqual(first);
    expect(pair[1]!.params.sharedProtection?.enabled).toBe(true);
    expect(state.unsharedFaces.map(l => l.id)).toEqual([first.id]);
    expect(state.protectAllFaces()).toBe(true);
    expect(state.unsharedFaces).toHaveLength(0);
    editor.undoDraft(); expect(layers()).toEqual(pair);
    editor.redoDraft(); expect(layers().every(l => l.params.sharedProtection?.enabled)).toBe(true);
  });
  it("does not grant protection retroactively after a service upgrade", async () => {
    capability(null);
    const state = await selected(["face-2"]);
    expect(state.createSelections()).toBe(true);
    expect(layers()[0]!.params).toEqual(defaultRetouch());
    capability("READY"); state.toggle("face-1"); state.previewReady = true;
    expect(state.createSelections()).toBe(true);
    expect(layers().map(l => l.params.sharedProtection?.enabled)).toEqual([undefined, true]);
  });
  it("shares a creative manual face with studio without exposing the studio bulk action", async () => {
    const ws = useWorkspace(); ws.mode = "creative";
    const state = await selected(["face-1"]);
    expect(state.createSelections()).toBe(true);
    const first = clone(layers()[0]);
    expect(first!.params.sharedProtection?.enabled).toBe(true);
    ws.mode = "studio"; state.toggle("face-2"); state.previewReady = true;
    expect(state.createSelections()).toBe(true);
    expect(layers()[0]).toEqual(first); expect(state.unsharedFaces).toHaveLength(0);
    useEditor().undoDraft(); expect(layers()).toEqual([first]);
  });
  it("drops the previous photo's pending selection and protection state on navigation", async () => {
    const editor = useEditor(), state = await selected(["face-1"]);
    expect(state.createSelections()).toBe(true);
    const first = clone(layers()); state.toggle("face-2"); state.previewReady = true;
    await editor.open("p2");
    expect(state.createSelections()).toBe(false); expect(state.protectedFaces).toHaveLength(0);
    expect(layers()).toHaveLength(0);
    await editor.open("p1"); expect(layers()).toEqual(first);
  });
});
