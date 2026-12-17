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
afterEach(() => {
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
describe("editor correctness", () => {
  it("preserves the same dirty draft, selection and history when changing modes without saving", async () => {
    const store = useEditor(),
      ws = useWorkspace();
    const save = vi.spyOn(api, "save");
    await store.open("p1");
    ws.selection = ["p1", "p2"];
    store.color("exposureEv", 1.35);
    const doc = store.active!;
    await waitFor(() => !!doc.hash);
    ws.setMode("creative");
    ws.setMode("studio");
    expect(store.active).toBe(doc);
    expect(doc.draft.colorNodes[0]!.params.exposureEv).toBe(1.35);
    expect(doc.dirty).toBe(true);
    expect(ws.selection).toEqual(["p1", "p2"]);
    expect(doc.history).toHaveLength(1);
    expect(save).not.toHaveBeenCalled();
  });
  it("rejects late preview responses and every mismatched correlation field", async () => {
    const store = useEditor(),
      tasks = useTasks();
    await store.open("p1");
    const doc = store.active!;
    doc.hash = "latest-hash";
    doc.ticket = {
      previewQuality: "EXACT", jobId: "job-new",
      revisionId: "r0",
      draftHash: doc.hash,
      renderKey: "render-new",
    };
    doc.dirty = true;
    const job: Job = {
      id: "job-new",
      type: "PREVIEW",
      state: "SUCCEEDED",
      photoId: "p1",
      revisionId: "r0",
      progress: 1,
      stage: "done",
      request: {
        basisRevisionId: "r0",
        draftHash: "latest-hash",
        renderKey: "render-new",
      },
      artifacts: [
        {
          id: "fresh",
          role: "PREVIEW",
          mime: "image/png",
          width: 500,
          height: 750,
          size: 500,
          sha256: "hash",
          url: "/api/v1/artifacts/fresh/content",
        },
      ],
      createdAt: revision.createdAt,
      updatedAt: revision.createdAt,
    };
    for (const wrong of [
      { ...job, id: "job-old" },
      { ...job, photoId: "p2" },
      { ...job, revisionId: "old-baseline" },
      { ...job, request: { ...job.request, draftHash: "old-hash" } },
      { ...job, request: { ...job.request, renderKey: "old-render" } },
    ])
      tasks.set(wrong);
    expect(doc.previewUrl).toContain("proxy");
    tasks.set(job);
    expect(doc.previewUrl).toContain("fresh");
  });
  it("retains unsaved edits and blocks overwrite after optimistic lock conflict", async () => {
    const store = useEditor();
    await store.open("p1");
    store.color("contrast", 0.4);
    await waitFor(() => !!store.active!.hash);
    const hash = store.active!.hash;
    vi.spyOn(api, "save").mockRejectedValue(
      new ApiError(409, "VERSION_CONFLICT", "版本冲突"),
    );
    expect(await store.save()).toBe(false);
    expect(store.active!.conflict).toBe(true);
    expect(store.active!.dirty).toBe(true);
    expect(store.active!.draft.colorNodes[0]!.params.contrast).toBe(0.4);
    expect(store.active!.basisId).toBe("r0");
    expect(store.active!.hash).toBe(hash);
    expect(saved.has("tart:draft:p1")).toBe(true);
    store.color("contrast", 0.6);
    expect(store.active!.draft.colorNodes[0]!.params.contrast).toBe(0.4);
  });
  it("returns the exact saved revision even if preview completion outlives the editor basis", async () => {
    const store = useEditor(); await store.open("p1"); store.color("exposureEv", .7);
    const receipt = { ...clone(revision), id: "saved-a", parentId: "r0", seq: 1, recipe: clone(store.active!.draft) };
    vi.spyOn(api, "save").mockResolvedValue({ photo: { ...clone(photo), currentRevisionId: receipt.id,
      currentRevision: receipt, previewArtifactId: null, version: 2 }, revision: receipt });
    let finish!: () => void;
    vi.spyOn(api, "preview").mockImplementation(() => new Promise((_resolve, reject) => {
      finish = () => reject(new Error("preview unavailable"));
    }));
    const operation = store.saveRevision("p1");
    await waitFor(() => !!finish);
    store.active!.basisId = "later-basis";
    finish();
    expect(await operation).toEqual(receipt);
    expect(store.active!.history.some(r => r.id === receipt.id)).toBe(true);
  });
  it("keeps boolean save success and the new revision receipt available to callers", async () => {
    const store = useEditor(); await store.open("p1"); store.color("contrast", .2);
    const receipt = { ...clone(revision), id: "saved-a", recipe: clone(store.active!.draft) };
    vi.spyOn(api, "save").mockResolvedValue({ photo: { ...clone(photo), currentRevisionId: receipt.id,
      currentRevision: receipt, version: 2 }, revision: receipt });
    expect(await store.save("p1")).toBe(true);
    expect(store.active!.basisId).toBe(receipt.id);
    expect(store.active!.dirty).toBe(false);
    expect(saved.has("tart:draft:p1")).toBe(false);
    expect(await store.saveRevision("p1")).toBeNull();
    expect(await store.save("p1")).toBe(false);
  });
  it("returns no receipt on conflict and retains the user's draft", async () => {
    const store = useEditor(); await store.open("p1"); store.color("exposureEv", .6);
    vi.spyOn(api, "save").mockRejectedValue(new ApiError(409, "VERSION_CONFLICT", "版本冲突"));
    expect(await store.saveRevision("p1")).toBeNull();
    expect(store.active!.conflict).toBe(true); expect(store.active!.dirty).toBe(true);
    expect(store.active!.draft.colorNodes[0]!.params.exposureEv).toBe(.6);
    expect(store.active!.basisId).toBe("r0"); expect(saved.has("tart:draft:p1")).toBe(true);
  });
  it("does not discard a dirty draft when history movement itself conflicts", async () => {
    const store = useEditor(),
      ui = useUi();
    await store.open("p1");
    store.color("shadows", 0.7);
    await waitFor(() => !!store.active!.hash);
    vi.spyOn(ui, "ask").mockResolvedValue("discard");
    vi.spyOn(api, "move").mockRejectedValue(
      new ApiError(409, "VERSION_CONFLICT", "版本冲突"),
    );
    await store.move("r-other");
    expect(store.active!.dirty).toBe(true);
    expect(store.active!.draft.colorNodes[0]!.params.shadows).toBe(0.7);
    expect(store.active!.conflict).toBe(true);
  });
  it("offers stale-baseline recovery without applying before an explicit confirmation", async () => {
    const recovered = clone(recipe);
    recovered.colorNodes[0]!.params.exposureEv = 2;
    saved.set(
      "tart:draft:p1",
      JSON.stringify({
        projectId: "project",
        photoId: "p1",
        basisRevisionId: "r-old",
        recipe: recovered,
        draftHash: await recipeHash(recovered),
        savedAt: revision.createdAt,
      }),
    );
    const store = useEditor();
    await store.open("p1");
    expect(store.active!.recovery).toBeDefined();
    expect(store.active!.draft.colorNodes[0]!.params.exposureEv).toBe(0);
    vi.spyOn(useUi(), "ask").mockResolvedValue("cancel");
    await store.recover(true);
    expect(store.active!.recovery).toBeDefined();
    expect(store.active!.dirty).toBe(false);
  });
  it("reattaches a retried preview only while its draft and baseline still match", async () => {
    const store = useEditor(),
      tasks = useTasks();
    await store.open("p1");
    const doc = store.active!;
    doc.hash = "h";
    doc.dirty = true;
    doc.ticket = {
      previewQuality: "EXACT", jobId: "old",
      revisionId: "r0",
      draftHash: "h",
      renderKey: "render",
    };
    const job: Job = {
      id: "new",
      type: "PREVIEW",
      state: "SUCCEEDED",
      photoId: "p1",
      revisionId: "r0",
      progress: 1,
      stage: "done",
      request: {
        basisRevisionId: "r0",
        draftHash: "h",
        renderKey: "render",
        retryOf: "old",
      },
      artifacts: [
        {
          id: "retry-image",
          role: "PREVIEW",
          mime: "image/png",
          width: 500,
          height: 750,
          size: 500,
          sha256: "hash",
          url: "",
        },
      ],
      createdAt: revision.createdAt,
      updatedAt: revision.createdAt,
    };
    vi.spyOn(api, "retry").mockResolvedValue(job);
    await tasks.retry("old");
    expect(doc.previewUrl).toContain("retry-image");
    doc.ticket = {
      previewQuality: "EXACT", jobId: "old",
      revisionId: "r0",
      draftHash: "h",
      renderKey: "render",
    };
    doc.hash = "changed";
    doc.previewUrl = "unchanged";
    await tasks.retry("old");
    expect(doc.previewUrl).toBe("unchanged");
    expect(doc.ticket.jobId).toBe("old");
  });
  it("persists a draft even if a save fails before its initial asynchronous hash finishes", async () => {
    const store = useEditor();
    await store.open("p1");
    vi.spyOn(api, "save").mockRejectedValue(
      new ApiError(0, "OFFLINE", "离线", true),
    );
    store.color("exposureEv", 1.8);
    await store.save();
    const stored = JSON.parse(saved.get("tart:draft:p1")!);
    expect(stored.recipe.colorNodes[0].params.exposureEv).toBe(1.8);
    expect(stored.draftHash).toBe(await recipeHash(store.active!.draft));
  });
  it("constrains crop to normalized original-image bounds", () => {
    expect(normalizeCrop({ x: 0.9, y: 0.8, width: 0.5, height: 0.7 })).toEqual({
      x: 0.9,
      y: 0.8,
      width: 1 - 0.9,
      height: 1 - 0.8,
    });
    const crop = normalizeCrop({ x: -1, y: 2, width: 0, height: 9 });
    expect(crop.x).toBe(0);
    expect(crop.y).toBe(0.99);
    expect(crop.width).toBe(0.01);
    expect(crop.height).toBeLessThanOrEqual(1 - crop.y);
  });
});

describe("R3 draft operation history (mock API)", () => {
  it("recovers removed stroke and copied/sorted/deleted source with separate undo/redo", async () => {
    const e = useEditor(); await e.open("p1"); const m = useMasks(); m.add("BRUSH");
    const source = m.selectedId;
    m.appendStroke({ mode: "ADD", radius: .05, hardness: .5, opacity: .6, points: [[.2,.3],[.4,.5]] });
    m.undoStroke(); expect(m.selected!.mask).toMatchObject({ strokes: [] });
    e.undoDraft(); expect(m.selected!.mask).toMatchObject({ strokes: [{ opacity: .6 }] });
    e.redoDraft(); expect(m.selected!.mask).toMatchObject({ strokes: [] });
    e.undoDraft(); m.background({ mode: "SOLID", foregroundMaskId: source, backgroundBlobId: null, color: "#aabbcc" });
    expect(e.active!.draft.background).toMatchObject({ color: "#AABBCC" });
    m.duplicate(); const copy = m.selectedId; e.undoDraft(); expect(m.layers.map(l => l.id)).toEqual([source]);
    e.redoDraft(); m.select(copy); m.reorder(-1); e.undoDraft(); expect(m.layers.map(l => l.id)).toEqual([source,copy]);
    m.select(source); m.remove(); expect(e.active!.draft.background.mode).toBe("KEEP");
    e.undoDraft(); expect(e.active!.draft.background).toMatchObject({ mode: "SOLID", foregroundMaskId: source });
    expect(m.layers).toHaveLength(2); expect(e.active!.basisId).toBe("r0");
  });
  it("keeps historical undo's restore-formal semantics", async () => {
    const e = useEditor(); await e.open("p1"); const m = useMasks(); m.add("BRUSH");
    m.appendStroke({ mode: "ADD", radius: .05, hardness: 1, opacity: 1, points: [[.5,.5]] });
    vi.spyOn(useUi(),"ask").mockResolvedValue("discard");
    await e.undo(); expect(e.active!.draft).toEqual(e.active!.base); expect(e.active!.dirty).toBe(false);
    expect(e.canUndoDraft).toBe(false); expect(e.canRedoDraft).toBe(false);
  });
  it("does not record invalid values or no-ops, and clears redo after a new edit", async () => {
    const e = useEditor(); await e.open("p1");
    expect(e.update(r => { (r as any).background = {}; })).toBe(false); expect(e.canUndoDraft).toBe(false);
    e.update(() => {}); expect(e.canUndoDraft).toBe(false);
    const m = useMasks(); m.add("BRUSH"); m.color("tint",.2); e.undoDraft(); expect(e.canRedoDraft).toBe(true);
    m.color("contrast",.3); expect(e.canRedoDraft).toBe(false);
  });
  it("ignores malformed recovered recipe even with a matching hash", async () => {
    const r = defaultRecipe(); (r as any).background = {};
    saved.set("tart:draft:p1", JSON.stringify({ projectId: "project",photoId:"p1",basisRevisionId:"r0",recipe:r,draftHash:await recipeHash(r) }));
    const e = useEditor(); await e.open("p1"); expect(e.active!.recovery).toBeUndefined(); expect(e.canEdit).toBe(true);
  });
  it("recovers valid brush/background and shares it across modes", async () => {
    const e = useEditor(); await e.open("p1"); const m = useMasks(); m.add("BRUSH");
    m.appendStroke({ mode: "ADD", radius: .05, hardness: 1, opacity: 1, points: [[.5,.5]] });
    m.background({ mode: "TRANSPARENT", foregroundMaskId: m.selectedId, backgroundBlobId: null });
    await waitFor(() => !!saved.get("tart:draft:p1") && JSON.parse(saved.get("tart:draft:p1")!).recipe.background.mode === "TRANSPARENT");
    const snapshot = clone(e.active!.draft); delete e.documents.p1; await e.open("p1");
    expect(e.active!.recovery?.recipe).toEqual(snapshot); await e.recover(true);
    useWorkspace().setMode("creative"); expect(e.active!.draft).toEqual(snapshot);
  });
});


describe("R4 retouch shared state (mock API)", () => {
  it("updates parameters safely without color conversion or invalid history/preview writes", async () => {
    const e = useEditor(); await e.open("p1"); const m = useMasks(); m.addRetouch("BRUSH");
    const source = m.selectedId;
    expect(m.selected).toMatchObject({ kind: "LOCAL_RETOUCH", params: { amount: .35, radius: .006, detailProtection: .65 } });
    m.retouch("amount", .72); m.retouch("radius", .012); m.retouch("detailProtection", .48);
    const valid = clone(e.active!.draft), generation = e.active!.generation;
    for (const value of [NaN, Infinity, -.1, 1.1, true, null, "0.5"]) m.retouch("amount", value as number);
    m.retouch("radius", .0009); m.retouch("radius", .0301);
    m.retouch("extra" as "amount", .1); m.color("exposureEv", 2); m.color("tint", .2); m.upgradeColor();
    expect(e.active!.draft).toEqual(valid); expect(e.active!.generation).toBe(generation);
    e.undoDraft(); expect(m.selected).toMatchObject({ params: { detailProtection: .65 } });
    e.redoDraft(); expect(e.active!.draft).toEqual(valid);
    useWorkspace().setMode("creative"); expect(m.editing).toBe(false); expect(m.selectedId).toBe(source); expect(e.active!.draft).toEqual(valid);
    m.add("RADIAL"); const old = clone(m.selected); m.retouch("amount", .9); expect(m.selected).toEqual(old);
    m.upgradeColor(); expect(m.selected).toMatchObject({ kind: "LOCAL_COLOR", params: { exposureEv: .5 } });
    const color = clone(m.selected); m.retouch("radius", .02); expect(m.selected).toEqual(color);
    e.active!.busy = true; m.addRetouch("BRUSH"); m.select(source); m.retouch("amount", .9); expect(m.layers).toHaveLength(2); expect(m.selected).toMatchObject(valid.localAdjustments[0]!);
  });
  it("uses existing masks, stroke history, copy/order and atomic removal of a background source", async () => {
    const e = useEditor(); await e.open("p1"); const m = useMasks();
    for (const kind of ["BRUSH", "RADIAL", "LINEAR"] as const) { m.addRetouch(kind); expect(m.selected!.mask.kind).toBe(kind); }
    const source = m.layers[0]!.id; m.select(source);
    m.appendStroke({ mode: "ADD", radius: .05, hardness: .5, opacity: 1, points: [[.2,.3],[.4,.5]] });
    m.appendStroke({ mode: "ERASE", radius: .02, hardness: 1, opacity: .6, points: [[.3,.4]] });
    const beforeUndo = clone(m.selected); m.undoStroke(); e.undoDraft(); expect(m.selected).toEqual(beforeUndo); e.redoDraft();
    m.change(l => { l.enabled = false; l.mask.inverted = true; });
    m.background({ mode: "SOLID", foregroundMaskId: source, backgroundBlobId: null, color: "#aabbcc" });
    m.duplicate(); const copy = m.selectedId; expect(copy).not.toBe(source);
    m.retouch("amount", .8); expect(m.layers[0]).toMatchObject({ params: { amount: .35 } });
    m.reorder(-1); expect(m.layers[0]!.id).toBe(copy);
    const beforeDelete = clone(e.active!.draft); m.select(source); m.remove();
    expect(e.active!.draft.background.mode).toBe("KEEP"); e.undoDraft(); expect(e.active!.draft).toEqual(beforeDelete);
    e.redoDraft(); expect(e.active!.draft.background.mode).toBe("KEEP"); e.undoDraft();
    while (m.layers.length < 8) m.addRetouch("BRUSH");
    const full = clone(e.active!.draft); m.addRetouch("RADIAL"); m.duplicate(); expect(e.active!.draft).toEqual(full); expect(m.message).toContain("8");
  });
  it("persists and restores the complete retouch draft and rejects invalid recovered parameters", async () => {
    const e = useEditor(); await e.open("p1"); const m = useMasks(); m.addRetouch("LINEAR"); m.retouch("amount", .63); m.retouch("radius", .011);
    m.background({ mode: "TRANSPARENT", foregroundMaskId: m.selectedId, backgroundBlobId: null });
    await waitFor(() => JSON.parse(saved.get("tart:draft:p1") || "null")?.recipe.background.mode === "TRANSPARENT");
    const snapshot = clone(e.active!.draft); delete e.documents.p1; await e.open("p1");
    expect(e.active!.recovery?.recipe).toEqual(snapshot); await e.recover(true); useWorkspace().setMode("creative"); expect(e.active!.draft).toEqual(snapshot);
    const bad = clone(snapshot); if (bad.localAdjustments[0]!.kind === "LOCAL_RETOUCH") bad.localAdjustments[0]!.params.radius = 0;
    await waitFor(() => !!saved.get("tart:draft:p1"));
    const recovery = JSON.parse(saved.get("tart:draft:p1")!); recovery.recipe = bad; recovery.draftHash = await recipeHash(bad); saved.set("tart:draft:p1", JSON.stringify(recovery));
    delete e.documents.p1; await e.open("p1"); expect(e.active!.recovery).toBeUndefined(); expect(e.active!.draft.localAdjustments).toEqual([]);
  });
});
