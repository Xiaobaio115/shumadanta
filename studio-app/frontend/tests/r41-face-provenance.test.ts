import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import type { GeometryTarget, Job, ReshapeFeature } from "../src/api/types";
import { FEATURE_INFO, faceTargets } from "../src/domain/parametric-geometry";
import { clone, recipeHash } from "../src/domain/recipe";
import { FACE_MODEL_SHA256 } from "../src/domain/face-detection";
import { LANDMARK_MODEL_SHA256 } from "../src/domain/face-landmarks";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useFaceDetection } from "../src/stores/face-detection";
import { useParametricGeometry } from "../src/stores/parametric-geometry";
import { detection, photoFixture } from "./face-detection.fixture";

let pinia: ReturnType<typeof createPinia>;
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  const ws = useWorkspace(); ws.projectId = "project"; ws.mode = "studio";
  ws.capabilities = { tools: ["PARAMETRIC_RESHAPE", "FACE_LANDMARKS"].map(toolId => ({ toolId, availability: "READY", implementationState: "IMPLEMENTED", reason: "" })), worker: {} };
  vi.spyOn(api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  await useEditor().open("p1");
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
function restored(feature: ReshapeFeature = "FACE_WIDTH", groupId = "legacy-person"): GeometryTarget {
  return { id: "restored", groupId, kind: "PAIRED_RESHAPE", version: 1, enabled: true, feature,
    anchors: FEATURE_INFO[feature].count === 4 ? [[.12, .2], [.16, .2], [.2, .2], [.24, .2]] : [[.12, .2], [.24, .2]], amount: 0 };
}
function load(target: GeometryTarget) {
  const editor = useEditor(), shape = useParametricGeometry();
  // Existing nonzero targets must originate from a saved baseline.
  editor.active!.base.geometry.targets = [clone(target)];
  expect(editor.update(r => { r.geometry.targets = [target]; })).toBe(true);
  // A pending redo must survive a rejected slider/checkbox edit.
  expect(editor.update(r => { r.colorNodes[0]!.params.exposureEv = .1; })).toBe(true);
  editor.undoDraft();
  expect(editor.canUndoDraft).toBe(true); expect(editor.canRedoDraft).toBe(true);
  return { editor, shape };
}
function expectUnchanged(editor: ReturnType<typeof useEditor>, action: () => boolean) {
  const draft = editor.active!.draft, copy = clone(draft), undo = editor.canUndoDraft, redo = editor.canRedoDraft;
  expect(action()).toBe(false);
  expect(editor.active!.draft).toBe(draft); expect(editor.active!.draft).toEqual(copy);
  expect(editor.canUndoDraft).toBe(undo); expect(editor.canRedoDraft).toBe(redo);
}
const facial = (Object.keys(FEATURE_INFO) as ReshapeFeature[]).filter(f => FEATURE_INFO[f].mesh.length);
describe("R41 restored face ownership is based on the feature, not an ID prefix", () => {
  it.each(facial)("rejects unproven %s before changing draft or redo", feature => {
    const { editor, shape } = load(restored(feature));
    expectUnchanged(editor, () => shape.amount("restored", .2));
    expect(shape.error).toContain("对应关系"); expect(shape.message).toBe("");
  });
  it.each(["creative", "studio"] as const)("rejects a body-prefixed face target in %s mode", mode => {
    const { editor, shape } = load(restored("FACE_WIDTH", "body-imported")); useWorkspace().mode = mode;
    expectUnchanged(editor, () => shape.amount("restored", .2));
  });
  it("rejects re-enabling a restored nonzero face", () => {
    const { editor, shape } = load({ ...restored(), amount: .2, enabled: false });
    expectUnchanged(editor, () => shape.commit({ ...shape.targets[0]!, enabled: true }));
  });
  it("rejects calibrating a nonzero restored face", () => {
    const { editor, shape } = load({ ...restored(), amount: .2 }); shape.start("restored");
    expectUnchanged(editor, () => shape.anchor(0, [.6, .4]));
  });
  it.each(["zero", "disable", "remove"] as const)("keeps %s and undo/redo available for historical targets", action => {
    const original = { ...restored(), amount: .2 }, { editor, shape } = load(original);
    shape.select("restored");
    if (action === "zero") expect(shape.amount("restored", 0)).toBe(true);
    else if (action === "disable") expect(shape.commit({ ...shape.targets[0]!, enabled: false })).toBe(true);
    else shape.remove();
    expect(shape.targets.length === 0 || shape.targets[0]!.amount === 0 || !shape.targets[0]!.enabled).toBe(true);
    editor.undoDraft(); expect(shape.targets).toEqual([original]);
    editor.redoDraft(); expect(shape.targets.length === 0 || shape.targets[0]!.amount === 0 || !shape.targets[0]!.enabled).toBe(true);
  });
  it("keeps a genuine manual body target editable regardless of its historical group name", () => {
    const { shape } = load(restored("WAIST", "face-shape-manual-body"));
    expect(shape.amount("restored", .2)).toBe(true);
  });
  it("does not reclassify a body target as a trusted face", () => {
    const { editor, shape } = load(restored("WAIST", "body-imported"));
    expectUnchanged(editor, () => shape.commit({ ...shape.targets[0]!, feature: "FACE_WIDTH", amount: .2 }));
  });
  it("a restored active face also blocks editing another freshly detected face", async () => {
    const editor = useEditor(), shape = useParametricGeometry(), d = detection();
    d.version = "mediapipe-landmarks-v1"; d.modelSha256 = LANDMARK_MODEL_SHA256; d.detectorModelSha256 = FACE_MODEL_SHA256; d.skippedFaces = 0;
    d.faces = [d.faces[0]!];
    const face = d.faces[0]!; face.x = .1; face.y = .1; face.width = .14; face.height = .16;
    face.mesh = Array.from({ length: 478 }, (_, j) => [.12 + (j % 20) * .005, .12 + Math.floor(j / 20) * .005]);
    vi.spyOn(useFaceDetection(), "prepareFineDetection").mockResolvedValue({jobId:"fixture-fine", detection: d, isCurrent: () => true });
    expect(await shape.detect()).toBe(true);
    expect(shape.targets).toHaveLength(faceTargets(face).length);
    const historical = { ...restored(), amount: .2 };
    editor.active!.base.geometry.targets.push(clone(historical));
    expect(editor.update(r => { r.geometry.targets.push(historical); })).toBe(true);
    expectUnchanged(editor, () => shape.amount(shape.targets[0]!.id, .1));
    expect(shape.error).toContain("对应关系");
  });
});
