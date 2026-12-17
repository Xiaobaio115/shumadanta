import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import { faceLandmarksApi } from "../src/api/face-detection";
import type { FaceDetectionJob, Job, Recipe } from "../src/api/types";
import { FACE_MODEL_SHA256 } from "../src/domain/face-detection";
import { LANDMARK_MODEL_SHA256 } from "../src/domain/face-landmarks";
import { requiresFaceLandmarks } from "../src/domain/geometry-transition";
import { clone, recipeHash } from "../src/domain/recipe";
import { useAssistant } from "../src/stores/assistant";
import { useEditor, type Recovery } from "../src/stores/editor";
import { useFaceDetection } from "../src/stores/face-detection";
import { useParametricGeometry } from "../src/stores/parametric-geometry";
import { useTasks } from "../src/stores/tasks";
import { useUi } from "../src/stores/ui";
import { useWorkspace } from "../src/stores/workspace";
import { detection, photoFixture } from "./face-detection.fixture";

function fine(photoId: string, jobId = `fine-${photoId}`): FaceDetectionJob {
  const d = detection();
  Object.assign(d, { version: "mediapipe-landmarks-v1", modelSha256: LANDMARK_MODEL_SHA256,
    detectorModelSha256: FACE_MODEL_SHA256, skippedFaces: 0 });
  for (const f of d.faces) f.mesh = Array.from({ length: 478 }, (_, i) =>
    [f.x + .02 + (i % 20) * .005, f.y + .02 + Math.floor(i / 20) * .005]);
  return { photoId, jobId, state: "SUCCEEDED", progress: 1, errorCode: null, detection: d };
}
let pinia: ReturnType<typeof createPinia>;
const records = new Map<string, string>();
type Body = { recipe: Recipe; faceLandmarksJobId?: string; previewQuality?: string; draftHash?: string; basisRevisionId?: string; parentId?: string };
const sent: { id: string; route: string; body: Body }[] = [];
let failSave = false;
const drafts = () => sent.filter(x => x.route === "draft-previews");
const saves = () => sent.filter(x => x.route === "revisions");
const local = () => JSON.parse(records.get("tart:draft:p1")!) as Recovery;
async function boot() {
  pinia = createPinia(); setActivePinia(pinia);
  const ws = useWorkspace(); ws.projectId = "project"; ws.mode = "studio";
  ws.capabilities = { tools: ["PARAMETRIC_RESHAPE", "FACE_LANDMARKS"].map(toolId =>
    ({ toolId, availability: "READY", implementationState: "IMPLEMENTED", reason: "" })), worker: {} };
  await useEditor().open("p1");
  const faces = useFaceDetection(); faces.precision = "FINE"; await faces.restoreLatest();
  return useEditor();
}
beforeEach(async () => {
  records.clear(); sent.length = 0; failSave = false; vi.useFakeTimers();
  vi.stubGlobal("localStorage", { getItem: (k: string) => records.get(k) ?? null,
    setItem: (k: string, v: string) => records.set(k, v), removeItem: (k: string) => records.delete(k) });
  vi.stubGlobal("sessionStorage", undefined);
  vi.spyOn(api, "photo").mockImplementation(async id => photoFixture(id).photo);
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [photoFixture(id).revision] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(faceLandmarksApi, "latest").mockResolvedValue(null);
  vi.spyOn(faceLandmarksApi, "create").mockImplementation(async id => fine(id));
  // Exercise the actual client serializer for both writes, including omitted fields.
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/bootstrap")) return Response.json({ data: { nonce: "test" } });
    const [, id, route] = url.match(/\/photos\/([^/]+)\/(draft-previews|revisions|previews)$/)!;
    const body = JSON.parse(String(init.body)); sent.push({ id: id!, route: route!, body });
    if (route === "revisions") {
      if (failSave) return Response.json({ error: { message: "rejected" } }, { status: 422 });
      const { photo, revision } = photoFixture(id);
      Object.assign(revision, { id: id + "-saved", recipe: body.recipe, parentId: body.parentId, seq: 1 });
      photo.currentRevisionId = revision.id; photo.version++;
      return Response.json({ data: { photo, revision } });
    }
    return Response.json({ data: { jobId: "preview-" + sent.length, renderKey: "render", draftHash: body.draftHash,
      revisionId: body.basisRevisionId ?? body.revisionId, previewQuality: body.previewQuality } });
  });
  await boot();
});
async function settle() {
  await recipeHash(useEditor().active!.draft); await setImmediate();
}
async function preview() {
  await settle(); await vi.advanceTimersByTimeAsync(455); await setImmediate();
  return drafts().at(-1)!.body;
}
afterEach(async () => {
  await settle(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
async function activate() {
  const s = useParametricGeometry(); expect(await s.detect("face-1")).toBe(true);
  const target = s.targets.find(t => t.feature === "FACE_WIDTH")!;
  expect(s.amount(target.id, .1)).toBe(true); return target.id;
}

describe("R67 per-draft fine localization reference", () => {
  it("serializes only the external reference for FAST, EXACT, retry and save, even after replacement", async () => {
    const e = useEditor(), s = useParametricGeometry(), f = useFaceDetection();
    const id = await activate(); const proof = await f.prepareFineDetection();
    expect(proof?.jobId).toBe("fine-p1"); expect(Object.isFrozen(proof)).toBe(true);
    vi.mocked(faceLandmarksApi.create).mockResolvedValueOnce(fine("p1", "newer")); await f.start();
    expect(proof!.isCurrent()).toBe(false); expect(s.amount(id, .2)).toBe(false);
    e.color("exposureEv", .4);
    const first = await preview(); expect(first.previewQuality).toBe("FAST");
    expect(first.draftHash).toBe(await recipeHash(e.active!.draft));
    e.setPreviewQuality("EXACT"); expect((await preview()).previewQuality).toBe("EXACT");
    await e.retryPreview("result"); await preview(); expect(drafts()).toHaveLength(3);
    expect(await e.save()).toBe(true); expect(saves()).toHaveLength(1);
    for (const { body } of sent) {
      expect(body.faceLandmarksJobId).toBe("fine-p1"); expect(body.recipe).toEqual(first.recipe);
      expect(JSON.stringify(body.recipe)).not.toMatch(/fine-p1|faceLandmarksJobId|jobId/);
    }
    expect(e.active!.faceLandmarksJobId).toBeUndefined();
    e.color("exposureEv", .6); expect(await preview()).not.toHaveProperty("faceLandmarksJobId");
    await e.save(); expect(saves().at(-1)!.body).not.toHaveProperty("faceLandmarksJobId");
  });
  it("preserves the reference for remaining unsaved faces and restores the matching history entry", async () => {
    const e = useEditor(), s = useParametricGeometry(), id = await activate();
    const other = s.targets.find(t => t.id !== id)!; expect(s.amount(other.id, .1)).toBe(true);
    expect(s.amount(id, 0)).toBe(true); expect((await preview()).faceLandmarksJobId).toBe("fine-p1");
    expect(s.amount(other.id, 0)).toBe(true); expect(await preview()).not.toHaveProperty("faceLandmarksJobId");
    e.undoDraft(); expect((await preview()).faceLandmarksJobId).toBe("fine-p1");
    e.redoDraft(); expect(await preview()).not.toHaveProperty("faceLandmarksJobId");
    e.undoDraft(); const draft = e.active!.draft;
    expect(e.update(r => { r.geometry.targets.find(t => t.id === other.id)!.amount = .05; })).toBe(false);
    expect(e.active!.draft).toBe(draft); expect(e.canRedoDraft).toBe(true);
  });
  it("never borrows the active photo's job for background previews or batch saves", async () => {
    const e = useEditor(); await activate(); await e.open("p2"); await activate(); await preview();
    await e.saveRevision("p1"); await e.saveRevision("p2");
    for (const requests of [drafts(), saves()]) {
      expect(requests.map(r => r.id).sort()).toEqual(["p1", "p2"]);
      for (const { id, body } of requests) {
        expect(body.faceLandmarksJobId).toBe("fine-" + id); expect(body.recipe.source!.photoId).toBe(id);
      }
    }
  });
  it("uses the same job for assistant preview and application, then undo and redo", async () => {
    await activate(); const e = useEditor(), a = useAssistant(); await a.generate("NATURAL_BRIGHT");
    const c = a.candidate!; expect(drafts()[0]!.body).toMatchObject({ faceLandmarksJobId: "fine-p1", previewQuality: "EXACT" });
    expect(c.recipe).not.toHaveProperty("faceLandmarksJobId");
    useTasks().set({ id: c.ticket!.jobId, photoId: c.photoId, revisionId: c.revisionId, state: "SUCCEEDED",
      request: { basisRevisionId: c.revisionId, draftHash: c.hash, renderKey: "render" },
      type: "PREVIEW", progress: 1, stage: "done", createdAt: "2026-12-14T00:00:00Z", updatedAt: "2026-12-14T00:00:01Z",
      artifacts: [{ id: "image", role: "PREVIEW", mime: "image/png", width: 342, height: 512,
        size: 1024, sha256: "a".repeat(64), url: "/api/v1/artifacts/image/content" }] });
    expect(await a.apply()).toBe(true); e.undoDraft(); expect(e.active!.draft).toEqual(c.sourceRecipe);
    e.redoDraft(); expect(e.active!.draft).toEqual(c.recipe); expect((await preview()).faceLandmarksJobId).toBe("fine-p1");
  });
  it("recovers the same job after a rejected save and restart without guessing from latest", async () => {
    const e = useEditor(); await activate(); failSave = true; expect(await e.save()).toBe(false);
    const record = local(); expect(record.faceLandmarksJobId).toBe("fine-p1");
    expect(record.draftHash).toBe(await recipeHash(record.recipe)); expect(record.recipe).not.toHaveProperty("faceLandmarksJobId");
    disposePinia(pinia); failSave = false; const restored = await boot(); await restored.recover(true);
    expect(restored.active!.draft).toEqual(record.recipe); expect((await preview()).faceLandmarksJobId).toBe("fine-p1");
    restored.undoDraft(); expect(restored.active!.faceLandmarksJobId).toBeUndefined(); restored.redoDraft();
    expect(await restored.save()).toBe(true); expect(saves().at(-1)!.body.faceLandmarksJobId).toBe("fine-p1");
    expect(records.has("tart:draft:p1")).toBe(false); expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
  });
  it.each(["missing", "source", "blank"])("keeps the original draft untouched on %s recovery proof", async kind => {
    await activate(); await settle(); const record = local(); disposePinia(pinia);
    if (kind === "source") record.recipe.source!.photoId = "p2";
    else record.faceLandmarksJobId = kind === "blank" ? " " : undefined;
    record.draftHash = await recipeHash(record.recipe); records.set("tart:draft:p1", JSON.stringify(record));
    const e = await boot(), before = e.active!.draft; await e.recover(true);
    expect(e.active!.recovery).toBeDefined(); expect(e.active!.draft).toBe(before); expect(e.canUndoDraft).toBe(false);
    expect(useUi().error).toContain("重新定位"); expect(sent).toHaveLength(0);
  });
  it("rechecks a changed baseline and omits proof for legacy color, disable, zero and delete", async () => {
    const e = useEditor(), s = useParametricGeometry(), id = await activate();
    const remote = photoFixture(); remote.revision.recipe = clone(e.active!.draft);
    remote.revision.id = "new-parent"; remote.photo.currentRevisionId = remote.revision.id;
    vi.mocked(api.photo).mockResolvedValueOnce(remote.photo); e.active!.conflict = true;
    const work = e.resolveConflict(); useUi().answer("keep"); await work;
    expect(e.active!.basisId).toBe("new-parent"); expect(e.active!.faceLandmarksJobId).toBeUndefined();
    e.color("exposureEv", .2); expect(await preview()).not.toHaveProperty("faceLandmarksJobId");
    const original = s.targets.find(t => t.id === id)!;
    expect(s.commit({ ...original, enabled: false })).toBe(true); expect(await preview()).not.toHaveProperty("faceLandmarksJobId");
    e.undoDraft(); expect(s.amount(id, 0)).toBe(true); expect(await preview()).not.toHaveProperty("faceLandmarksJobId");
    e.undoDraft(); s.select(id); s.remove(); expect(await e.save()).toBe(true);
    expect(saves()[0]!.body).not.toHaveProperty("faceLandmarksJobId");
  });
  it("rejects a changed job identity even when the face data looks identical", async () => {
    const f = useFaceDetection(), s = useParametricGeometry(); expect(await s.detect()).toBe(true);
    f.job!.jobId = "another"; expect(await f.prepareFineDetection()).toBeNull();
    expect(s.amount(s.targets[0]!.id, .1)).toBe(false); expect(await preview()).not.toHaveProperty("faceLandmarksJobId");
  });
  it("compares all effective operations in render order, including manual and body changes", async () => {
    await activate(); const base = clone(useEditor().active!.draft.geometry);
    base.targets = base.targets.slice(0, 2).map(t => ({ ...t, amount: .2 }));
    base.manualControlPoints = [{ id: "m", kind: "TRANSLATE", version: 1, enabled: true, x: .2, y: .3, dx: .01, dy: 0, radius: .1, strength: .4 }];
    const check = (change: (g: Recipe["geometry"]) => void) => {
      const next = clone(base); change(next); return requiresFaceLandmarks(base, next);
    };
    expect(check(g => g.targets.reverse())).toBe(true);
    expect(check(g => g.targets[0]!.anchors[0]![0] += .01)).toBe(true);
    expect(check(g => g.targets[0]!.groupId = "other")).toBe(true);
    expect(check(g => g.manualControlPoints[0]!.strength = .1)).toBe(true);
    expect(check(g => g.targets[0]!.feature = "WAIST")).toBe(true);
    expect(check(g => { g.manualControlPoints = []; g.targets.shift(); })).toBe(false);
    expect(check(g => { g.targets = []; g.manualControlPoints[0]!.strength = .5; })).toBe(false);
  });
});
