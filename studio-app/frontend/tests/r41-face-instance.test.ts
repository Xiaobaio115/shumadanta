import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import { faceDetectionApi, faceLandmarksApi } from "../src/api/face-detection";
import type { FaceDetection, FaceDetectionJob, GeometryTarget, Job } from "../src/api/types";
import { FACE_MODEL_SHA256, faceDetectionError } from "../src/domain/face-detection";
import { LANDMARK_MODEL_SHA256 } from "../src/domain/face-landmarks";
import { faceTargets } from "../src/domain/parametric-geometry";
import { clone, recipeHash } from "../src/domain/recipe";
import { useEditor } from "../src/stores/editor";
import { useFaceDetection } from "../src/stores/face-detection";
import { useParametricGeometry } from "../src/stores/parametric-geometry";
import { useWorkspace } from "../src/stores/workspace";
import { detection, photoFixture } from "./face-detection.fixture";

let pinia: ReturnType<typeof createPinia>;

function fineDetection(firstFaceOffset = 0): FaceDetection {
  const result = detection();
  result.version = "mediapipe-landmarks-v1";
  result.modelSha256 = LANDMARK_MODEL_SHA256;
  result.detectorModelSha256 = FACE_MODEL_SHA256;
  result.skippedFaces = 0;
  result.faces.forEach((face, index) => {
    const offset = index === 0 ? firstFaceOffset : 0;
    face.mesh = Array.from({ length: 478 }, (_, i) => [
      face.x + .02 + (i % 20) * .005 + offset,
      face.y + .02 + Math.floor(i / 20) * .005 + offset,
    ]);
  });
  return result;
}
function fineJob(result = fineDetection(), jobId = "fine-1"): FaceDetectionJob {
  return { jobId, photoId: "p1", state: "SUCCEEDED", progress: 1, errorCode: null, detection: clone(result) };
}
function faceWidth(): GeometryTarget {
  const target = useParametricGeometry().targets.find(t => t.groupId === "face-shape-face-1" && t.feature === "FACE_WIDTH");
  expect(target).toBeDefined();
  return clone(target!);
}

beforeEach(async () => {
  vi.useFakeTimers();
  pinia = createPinia(); setActivePinia(pinia);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network request in face-instance regression")));
  const ws = useWorkspace(); ws.projectId = "project"; ws.mode = "studio";
  ws.capabilities = {
    tools: ["PARAMETRIC_RESHAPE", "FACE_LANDMARKS"].map(toolId => ({
      toolId, availability: "READY", implementationState: "IMPLEMENTED", reason: "",
    })), worker: {},
  };
  vi.spyOn(api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(api, "draft").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "FAST" });
  vi.spyOn(api, "preview").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "EXACT" });
  vi.spyOn(faceDetectionApi, "latest").mockResolvedValue(null);
  vi.spyOn(faceLandmarksApi, "latest").mockResolvedValue(null);
  vi.spyOn(faceLandmarksApi, "create").mockImplementation(async () => fineJob());
  await useEditor().open("p1");
  const faces = useFaceDetection(); faces.precision = "FINE";
  await faces.restoreLatest();
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate();
  disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

async function locate() {
  const editor = useEditor(), faces = useFaceDetection(), shape = useParametricGeometry();
  // The API boundary alone is mocked: generation changes and prepared proofs are real.
  expect(vi.isMockFunction(faces.prepareFineDetection)).toBe(false);
  expect(faceDetectionError(fineDetection(), fineDetection())).toBe("");
  expect(await shape.detect("face-1")).toBe(true);
  expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
  expect(shape.targets).toHaveLength(faceTargets(fineDetection().faces[0]!).length);
  const proof = await faces.prepareFineDetection();
  expect(proof).not.toBeNull(); expect(proof!.isCurrent()).toBe(true);
  return { editor, faces, shape, proof: proof!, original: faceWidth() };
}
async function replaceAfterDetection(offset: number) {
  const state = await locate();
  const { editor, faces, shape, proof, original } = state;
  shape.select(original.id); shape.remove();
  const removed = clone(editor.active!.draft);
  const next = fineDetection(offset);
  expect(faceDetectionError(next, next)).toBe("");
  vi.mocked(faceLandmarksApi.create).mockResolvedValue(fineJob(next, "fine-2"));
  await faces.start();
  expect(faces.detection).toEqual(next); expect(proof.isCurrent()).toBe(false);
  // The stale-proof guard works before the deleted feature is recreated.
  const untouched = editor.active!.draft;
  expect(shape.amount(shape.targets[0]!.id, .1)).toBe(false);
  expect(editor.active!.draft).toBe(untouched);
  expect(await shape.detect("face-1")).toBe(true);
  expect(faceLandmarksApi.create).toHaveBeenCalledTimes(2);
  const replacement = faceWidth(), rebuilt = clone(editor.active!.draft);
  return { ...state, removed, replacement, rebuilt };
}

describe("R41 automatic face target instances keep their own detection provenance", () => {
  it.each([0, .02])("rejects an old instance restored after redetection (mesh offset %s) without consuming redo", async offset => {
    const { editor, shape, proof, original, replacement, removed, rebuilt } = await replaceAfterDetection(offset);
    if (offset) expect(replacement.anchors).not.toEqual(original.anchors);
    else expect(replacement.anchors).toEqual(original.anchors);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(removed);
    editor.undoDraft(); expect(faceWidth()).toEqual(original);
    expect(proof.isCurrent()).toBe(false); expect(editor.canRedoDraft).toBe(true);
    const draft = editor.active!.draft, copy = clone(draft), canUndo = editor.canUndoDraft;
    expect(shape.amount(original.id, .1)).toBe(false);
    expect(shape.error).toContain("对应关系"); expect(shape.message).toBe("");
    expect(editor.active!.draft).toBe(draft); expect(editor.active!.draft).toEqual(copy);
    expect(editor.canUndoDraft).toBe(canUndo); expect(editor.canRedoDraft).toBe(true);
    // Check the redo contents as well as the boolean: both history entries must survive.
    editor.redoDraft(); expect(editor.active!.draft).toEqual(removed);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(rebuilt);
    expect(editor.canRedoDraft).toBe(false);
  });

  it("keeps the new instance editable with the replacement detection and coordinates", async () => {
    const { editor, shape, proof, original, replacement } = await replaceAfterDetection(.02);
    expect(proof.isCurrent()).toBe(false);
    expect(replacement.anchors).not.toEqual(original.anchors);
    expect(shape.amount(replacement.id, .1)).toBe(true);
    expect(faceWidth()).toEqual({ ...replacement, amount: .1 }); expect(shape.error).toBe("");
    editor.undoDraft(); expect(faceWidth()).toEqual(replacement);
    editor.redoDraft(); expect(faceWidth()).toEqual({ ...replacement, amount: .1 });
    expect(shape.amount(replacement.id, .2)).toBe(true);
  });

  it("keeps ordinary undo and redo editable within one detection", async () => {
    const { editor, shape, proof, original } = await locate();
    expect(shape.amount(original.id, .1)).toBe(true);
    const edited = clone(editor.active!.draft);
    editor.undoDraft(); expect(faceWidth()).toEqual(original);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(edited);
    expect(proof.isCurrent()).toBe(true);
    expect(shape.amount(original.id, .2)).toBe(true);
    expect(faceWidth().amount).toBe(.2); expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
  });

  it("gives a recreated target a separate identity even within the same detection", async () => {
    const { editor, shape, proof, original } = await locate();
    shape.select(original.id); shape.remove();
    expect(await shape.detect("face-1")).toBe(true);
    const replacement = faceWidth();
    expect.soft(replacement.id).not.toBe(original.id);
    expect(replacement).toEqual({ ...original, id: replacement.id });
    expect(proof.isCurrent()).toBe(true); expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
    expect(shape.amount(replacement.id, .1)).toBe(true);
    editor.undoDraft(); expect(faceWidth()).toEqual(replacement);
    editor.undoDraft(); expect(shape.targets.some(t => t.feature === "FACE_WIDTH")).toBe(false);
    editor.undoDraft(); expect(faceWidth()).toEqual(original);
    expect(shape.amount(original.id, .2)).toBe(true);
    expect(faceWidth().amount).toBe(.2); expect(proof.isCurrent()).toBe(true);
  });

  it("deduplicates repeated detect calls by person and feature without replacing IDs or redo", async () => {
    const { editor, shape, original } = await locate();
    const firstPerson = clone(shape.targets);
    expect(shape.amount(original.id, .1)).toBe(true);
    const edited = clone(editor.active!.draft);
    editor.undoDraft();
    const draft = editor.active!.draft;
    expect(await shape.detect("face-1")).toBe(false);
    expect(editor.active!.draft).toBe(draft); expect(shape.targets).toEqual(firstPerson);
    expect(editor.canRedoDraft).toBe(true);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(edited);
    const retained = clone(shape.targets);
    expect(await shape.detect()).toBe(true);
    expect(shape.targets).toHaveLength(firstPerson.length * 2);
    for (const target of retained) expect(shape.targets.find(t => t.id === target.id)).toEqual(target);
    expect(new Set(shape.targets.map(t => JSON.stringify([t.groupId, t.feature]))).size).toBe(shape.targets.length);
    const all = editor.active!.draft, copy = clone(all);
    expect(await shape.detect()).toBe(false); expect(await shape.detect("face-2")).toBe(false);
    expect(editor.active!.draft).toBe(all); expect(editor.active!.draft).toEqual(copy);
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
  });
});
