import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { api, ApiError } from "../src/api/client";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useTasks } from "../src/stores/tasks";
import { useMasks } from "../src/stores/masks";
import { useUi } from "../src/stores/ui";
import {
  defaultRecipe,
  clone,
  recipeHash,
  normalizeCrop,
} from "../src/domain/recipe";
import type { Photo, Revision, Job } from "../src/api/types";
import { useReshape } from "../src/stores/reshape";
import { geometryError, recipeEditError, normalizeEditableRecipe, dragVector, pointPixels, sourceDimensions } from "../src/domain/reshape";
import type { ManualControlPoint } from "../src/api/types";
const point = (patch: Partial<ManualControlPoint> = {}): ManualControlPoint => ({ id: "warp-one", kind: "TRANSLATE", version: 1, enabled: true, x: .5, y: .5, dx: .08, dy: .04, radius: .2, strength: 0, ...patch });
const geometry = (points: unknown[] = [point()]) => ({ targets: [], manualControlPoints: points });
const recipe = defaultRecipe();
const revision: Revision = {
  id: "r0",
  photoId: "p1",
  parentId: null,
  seq: 0,
  recipeVersion: 2,
  recipe,
  recipeHash: "",
  label: "原图",
  createdAt: "2026-11-25T00:00:00Z",
};
const photo: Photo = {
  id: "p1",
  photoId: "p1",
  projectId: "project",
  displayName: "portrait.png",
  importState: "READY",
  format: "PNG",
  isRaw: false,
  width: 1200,
  height: 1800,
  orientation: 1,
  metadata: {},
  currentRevisionId: "r0",
  currentRevision: revision,
  version: 1,
  organization: { favorite: false, rating: 0, version: 0 },
  thumbnailArtifactId: "thumb",
  previewQuality: "EXACT",
  previewArtifactId: "proxy",
  processingState: "READY",
  createdAt: revision.createdAt,
};
let saved: Map<string, string>;
let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  saved = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  });
  useWorkspace().projectId = "project";
  vi.spyOn(api, "photo").mockResolvedValue(clone(photo));
  vi.spyOn(api, "revisions").mockResolvedValue({ items: [clone(revision)] });
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
});
afterEach(async () => {
  // Hashing is asynchronous; let pending persistence finish before disposing its timer owner.
  for (const doc of Object.values(useEditor().documents)) if (doc.generation && doc.dirty) { const hash = await recipeHash(doc.draft); await waitFor(() => doc.hash === hash); }
  disposePinia(pinia);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function waitFor(condition: () => boolean) {
  for (let i = 0; i < 50 && !condition(); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(condition()).toBe(true);
}

describe("R5 strict geometry", () => {
  it.each([null, undefined, [], {}, true, "geometry", { targets: [] }, { manualControlPoints: [] }, { ...geometry(), future: [] }, { ...geometry(), targets: null }, { ...geometry(), targets: {} }, { ...geometry(), manualControlPoints: {} }])("rejects malformed geometry %j", value => expect(geometryError(value)).not.toBe(""));
  it("only omitted geometry defaults, unknown future data is retained and rejected", () => {
    const r = defaultRecipe(); delete (r as any).geometry;
    expect(recipeEditError(r)).toBe(""); normalizeEditableRecipe(r); expect(r).toEqual(defaultRecipe());
    (r as any).geometry = undefined; expect(recipeEditError(r)).not.toBe("");
    (r as any).geometry = { targets: ["face"], manualControlPoints: [] };
    const snapshot = clone(r); expect(recipeEditError(r)).toContain("UNSUPPORTED_FEATURE"); normalizeEditableRecipe(r); expect(r).toEqual(snapshot);
  });
  it.each(Object.keys(point()))("requires point field %s even on disabled points", key => {
    const p: Record<string, unknown> = { ...point(), enabled: false }; delete p[key]; expect(geometryError(geometry([p]))).not.toBe("");
  });
  it.each([null, [], {}, { ...point(), extra: 1 }, { ...point(), kind: "translate" }, { ...point(), kind: "FUTURE" }, { ...point(), version: 2 }, { ...point(), version: 1.1 }, { ...point(), version: true }, { ...point(), version: "1" }, { ...point(), enabled: 1 }, { ...point(), enabled: null }])("rejects invalid point %j", p => expect(geometryError(geometry([p]))).not.toBe(""));
  for (const key of ["x", "y", "dx", "dy", "radius", "strength"]) {
    it.each([true, false, null, "0.1", NaN, Infinity, -Infinity, undefined])("rejects non-number " + key + "=%j", value => expect(geometryError(geometry([{ ...point(), [key]: value }]))).not.toBe(""));
  }
  it.each([{ x: -.001 }, { x: 1.001 }, { y: -.001 }, { y: 1.001 }, { dx: -.151 }, { dy: .151 }, { radius: .0199 }, { radius: .5001 }, { strength: -.001 }, { strength: 1.001 }, { dx: .15, dy: .15, radius: .5 }, { dx: .011, dy: 0, radius: .02 }])("rejects out of range parameters %j", patch => expect(geometryError(geometry([point(patch)]))).not.toBe(""));
  it("accepts inclusive boundaries, preserves order, validates zero and disabled points", () => {
    const points = [point({ x: 0, y: 1, dx: -.15, dy: 0, radius: .5, strength: 1 }), point({ id: "two", x: 1, y: 0, dx: 0, dy: -.01, radius: .02, enabled: false })];
    const g = geometry(points), before = clone(g); expect(geometryError(g)).toBe(""); expect(g).toEqual(before);
    expect(geometryError(geometry([point({ dx: .1 + 5e-13, dy: 0 })]))).toBe("");
    expect(geometryError(geometry([point({ dx: .1 + 2e-12, dy: 0 })]))).not.toBe("");
    expect(geometryError(geometry([point({ enabled: false, radius: 0 })]))).not.toBe("");
    expect(geometryError(geometry([point({ strength: 0, radius: 0 })]))).not.toBe("");
  });
  it.each(["", " \t\n", "\u0085", "\u001c\u001d\u001e\u001f", "\u00a0\u1680\u2000\u2028\u202f\u205f\u3000", "😀".repeat(101)])("rejects blank or long codepoint ID %j", id => expect(geometryError(geometry([point({ id })]))).not.toBe(""));
  it("permits FEFF and 100 astral codepoints, rejects duplicate IDs and 17 points", () => {
    for (const id of ["\ufeff", "😀".repeat(100)]) expect(geometryError(geometry([point({ id })]))).toBe("");
    expect(geometryError(geometry([point(), point()]))).not.toBe("");
    const full = Array.from({ length: 16 }, (_, i) => point({ id: String(i), enabled: false })); expect(geometryError(geometry(full))).toBe("");
    expect(geometryError(geometry([...full, point()]))).not.toBe("");
  });
});
describe("R5 source coordinates", () => {
  it("uses oriented full-resolution dimensions and W-1 instead of proxy pixels", () => {
    const size = sourceDimensions({ width: 4000, height: 6000, orientation: 6 }, { width: 1067, height: 1600 }); expect(size).toEqual({ width: 4000, height: 6000 });
    const p = point({ dx: .05, dy: -.03, strength: .7 });
    expect(pointPixels(p, size)).toEqual({ x: 1999.5, y: 2999.5, endX: 2199.5, endY: 2879.5, centerX: 2139.5, centerY: 2915.5, radius: 800 });
    const v = dragVector({ x: .5, y: .5 }, { x: .55, y: .52 }, size, .5);
    expect(v.dx).toBeCloseTo(.05 * 3999 / 4000, 14); expect(v.dy).toBeCloseTo(.02 * 5999 / 4000, 14);
    const zero = pointPixels({ ...p, strength: 0 }, size); expect(zero.endX).not.toBe(zero.x); expect(zero.centerX).toBe(zero.x);
  });
  it("clamps the vector norm with preserved direction including outside-image endpoints", () => {
    const v = dragVector({ x: .5, y: .5 }, { x: 2, y: -1 }, { width: 4001, height: 4001 }, .04);
    expect(Math.hypot(v.dx, v.dy)).toBeCloseTo(.02, 14); expect(v.dx).toBeCloseTo(-v.dy, 14);
    const tiny = dragVector({ x: 0, y: 0 }, { x: 1, y: 1 }, { width: 1, height: 1 }, .2); expect(tiny).toEqual({ dx: 0, dy: 0 });
  });
});
describe("R5 shared reshape store", () => {
  it("starting is a no-op; zero-strength commit enters one history entry, immediate parameter edits clamp atomically", async () => {
    const editor = useEditor(); await editor.open("p1"); const reshape = useReshape(), original = clone(editor.active!.draft);
    reshape.start(); expect(reshape.editing).toBe(true); expect(reshape.radius).toBe(.2); expect(reshape.strength).toBe(0); expect(editor.active!.draft).toEqual(original); expect(editor.canUndoDraft).toBe(false);
    expect(reshape.commit(point())).toBe(true); expect(reshape.selected!.strength).toBe(0); editor.undoDraft(); expect(editor.active!.draft).toEqual(original); expect(editor.canUndoDraft).toBe(false); editor.redoDraft();
    reshape.parameter("strength", .7); const before = clone(reshape.selected!); reshape.parameter("radius", .04);
    expect(reshape.selected).toMatchObject({ radius: .04, strength: .7 }); expect(Math.hypot(reshape.selected!.dx, reshape.selected!.dy)).toBeCloseTo(.02, 14); expect(reshape.selected!.dx / reshape.selected!.dy).toBeCloseTo(2, 14);
    editor.undoDraft(); expect(reshape.selected).toEqual(before); editor.redoDraft(); expect(reshape.radius).toBe(.04); expect(recipeEditError(editor.active!.draft)).toBe("");
  });
  it("blocks bad updates before history, storage or preview changes", async () => {
    const editor = useEditor(); await editor.open("p1"); const reshape = useReshape();
    expect(reshape.commit(point({ radius: 0 }))).toBe(false); expect(editor.canUndoDraft).toBe(false);
    expect(editor.update(r => { (r.geometry as any).future = []; })).toBe(false); expect(editor.active!.generation).toBe(0);
    expect(saved.has("tart:draft:p1")).toBe(false); expect(editor.active!.draft).toEqual(recipe);
    reshape.parameter("radius", NaN); expect(reshape.radius).toBe(.2);
  });
  it("preserves masks, retouch, background, colors and framing across modes, toggles and point operations", async () => {
    const editor = useEditor(); await editor.open("p1"); const masks = useMasks(), reshape = useReshape();
    masks.addRetouch("RADIAL"); masks.retouch("amount", .61); masks.background({ mode: "TRANSPARENT", foregroundMaskId: masks.selectedId, backgroundBlobId: null }); editor.color("contrast", .3); editor.rotate(); editor.crop({ x: .1, y: .1, width: .8, height: .8 });
    const original = clone(editor.active!.draft); reshape.start(); expect(masks.editing).toBe(false); reshape.commit(point());
    const current = clone(editor.active!.draft); useWorkspace().setMode("creative"); expect(reshape.editing).toBe(false); expect(editor.active!.draft).toEqual(current); expect(reshape.selected!.id).toBe("warp-one");
    reshape.start(); masks.locate(); expect(reshape.editing).toBe(false); reshape.start(); expect(masks.editing).toBe(false); editor.active!.cropEditing = true; expect(reshape.editing).toBe(false); reshape.start(); expect(editor.active!.cropEditing).toBe(false);
    reshape.enabled(false); expect(reshape.selected!.enabled).toBe(false); reshape.remove(); expect(editor.active!.draft).toEqual(original); editor.undoDraft(); expect(reshape.selected!.enabled).toBe(false); reshape.clear(); expect(editor.active!.draft).toEqual(original);
  });
  it("creates new points explicitly, enforces 16 point limit and allows edits at capacity", async () => {
    const editor = useEditor(); await editor.open("p1"); const reshape = useReshape();
    for (let i = 0; i < 16; i++) expect(reshape.commit(point({ id: String(i) }))).toBe(true);
    reshape.add(); expect(reshape.message).toContain("16"); expect(reshape.commit(point())).toBe(false); reshape.parameter("strength", .8); expect(reshape.selected!.strength).toBe(.8);
    reshape.remove(); reshape.add(); expect(reshape.selected).toBeUndefined(); reshape.parameter("strength", 0); expect(reshape.strength).toBe(0); expect(reshape.points).toHaveLength(15);
  });
  it("persists and recovers complete geometry; refuses unknown geometry even with a correct stored hash", async () => {
    const recovered = defaultRecipe(); recovered.geometry.manualControlPoints = [point({ strength: .7 }), point({ id: "two", enabled: false })];
    const recovery = { projectId: "project", photoId: "p1", basisRevisionId: "r0", recipe: recovered, draftHash: await recipeHash(recovered), savedAt: revision.createdAt };
    saved.set("tart:draft:p1", JSON.stringify(recovery)); const editor = useEditor(); await editor.open("p1"); await editor.recover(true); expect(editor.active!.draft).toEqual(recovered); expect(useReshape().selected).toEqual(recovered.geometry.manualControlPoints[0]);
    await waitFor(() => !!editor.active!.hash); disposePinia(pinia); pinia = createPinia(); setActivePinia(pinia); useWorkspace().projectId = "project";
    (recovered.geometry.manualControlPoints[0] as any).kind = "FUTURE"; recovery.draftHash = await recipeHash(recovered); saved.set("tart:draft:p1", JSON.stringify(recovery)); await useEditor().open("p1"); expect(useEditor().active!.recovery).toBeUndefined(); expect(useUi().error).toContain("校验失败"); expect(saved.has("tart:draft:p1")).toBe(true);
  });
  it("rejects invalid server geometry instead of silently dropping it", async () => {
    const bad = clone(photo); (bad.currentRevision!.recipe.geometry as any).future = [];
    vi.mocked(api.photo).mockResolvedValue(bad); const editor = useEditor(); await editor.open("p1"); expect(editor.active).toBeUndefined(); expect(editor.loadErrors.p1).toContain("geometry");
  });
  it("posts exactly one complete preview for one committed drag and saves its exact geometry", async () => {
    const editor = useEditor(); await editor.open("p1"); const reshape = useReshape();
    vi.spyOn(api, "draft").mockResolvedValue({ previewQuality: "EXACT", jobId: "j", revisionId: "r0", draftHash: "h", renderKey: "r" }); vi.spyOn(useTasks(), "add").mockImplementation(() => {});
    reshape.commit(point()); await waitFor(() => !!editor.active!.hash); await new Promise(resolve => setTimeout(resolve, 500)); expect(api.draft).toHaveBeenCalledTimes(1); expect(vi.mocked(api.draft).mock.calls[0]![3]).toEqual(editor.active!.draft);
    const final = clone(editor.active!.draft), next = { ...clone(revision), id: "r1", parentId: "r0", seq: 1, recipe: final }, nextPhoto = { ...clone(photo), currentRevision: next, currentRevisionId: "r1", version: 2 };
    vi.spyOn(api, "save").mockResolvedValue({ photo: nextPhoto, revision: next }); vi.mocked(api.revisions).mockResolvedValue({ items: [clone(revision), next] }); vi.spyOn(api, "preview").mockResolvedValue({ previewQuality: "EXACT", jobId: "saved", revisionId: "r1", renderKey: "r" });
    expect(await editor.save()).toBe(true); expect(editor.active!.draft.geometry).toEqual(final.geometry); expect(editor.active!.base.geometry).toEqual(final.geometry); expect(saved.has("tart:draft:p1")).toBe(false);
  });
});
