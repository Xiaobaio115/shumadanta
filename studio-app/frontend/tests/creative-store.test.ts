import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { api } from "../src/api/client";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useTasks } from "../src/stores/tasks";
import { useMasks } from "../src/stores/masks";
import { useOverlays } from "../src/stores/overlays";
import { useAssistant } from "../src/stores/assistant";
import { defaultRecipe, clone, recipeHash } from "../src/domain/recipe";
import type { Photo, Revision, Job, PreviewTicket } from "../src/api/types";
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


function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes,no) => { resolve = yes; reject = no }); return { promise, resolve, reject }; }
async function setup() {
  const editor = useEditor(); await editor.open("p1"); let serial = 0;
  vi.spyOn(api, "draft").mockImplementation(async (_id,_version,basis,_recipe,hash) => ({ previewQuality: "EXACT", jobId: "candidate-" + ++serial, revisionId: basis, draftHash: hash, renderKey: "render" }));
  return { editor, assistant: useAssistant(), tasks: useTasks() };
}
function candidateJob(): Job {
  const c = useAssistant().candidate!;
  return { id: c.ticket!.jobId, type: "PREVIEW", photoId: c.photoId, revisionId: c.revisionId, state: "SUCCEEDED", progress: 1, stage: "complete", request: { basisRevisionId: c.revisionId, draftHash: c.hash, renderKey: c.ticket!.renderKey }, artifacts: [{ id: "candidate-image", role: "PREVIEW", mime: "image/png", width: 100, height: 100, size: 10, sha256: "1".repeat(64), url: "/candidate.png" }], createdAt: revision.createdAt, updatedAt: revision.createdAt };
}
async function ready() { const context = await setup(); await context.assistant.generate("NATURAL_BRIGHT"); context.tasks.set(candidateJob()); expect(context.assistant.canApply).toBe(true); return context; }
describe("R6 creative shared stores", () => {
  it("shares all local tools and overlays across modes, and supports order/toggle/remove undo at capacity", async () => {
    const { editor } = await setup(), masks = useMasks(), overlays = useOverlays();
    for (const kind of ["LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL"] as const) masks.addCreative(kind, "RADIAL");
    expect(editor.active!.draft.localAdjustments.map(l => l.kind)).toEqual(["LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL"]);
    editor.update(r => { r.detail.denoise = .2; r.detail.clarity = .35; });
    overlays.add(); overlays.change(l => { if (l.kind === "TEXT") l.text = "R6"; });
    for (let i = 0; i < 15; i++) overlays.add("STAR");
    const snapshot = clone(editor.active!.draft); overlays.add("HEART"); expect(editor.active!.draft).toEqual(snapshot);
    const selectedId = overlays.selectedId; overlays.reorder(-1); expect(overlays.layers[14]!.id).toBe(selectedId);
    overlays.change(l => { l.enabled = false; }); overlays.remove(); expect(overlays.layers).toHaveLength(15); editor.undoDraft(); expect(overlays.selected?.enabled).toBeDefined(); expect(overlays.layers.find(l => l.id === selectedId)?.enabled).toBe(false);
    const shared = clone(editor.active!.draft); useWorkspace().setMode("creative"); expect(editor.active!.draft).toEqual(shared);
    expect(editor.update(r => { (r.overlays[0] as any).future = 1; })).toBe(false); expect(editor.active!.draft).toEqual(shared);
  });
  it("recovers the complete creative recipe and refuses unknown creative payload without erasing storage", async () => {
    const { editor } = await setup(); useMasks().addCreative("LOCAL_HEAL", "RADIAL"); useOverlays().add("RING"); editor.update(r => { r.detail.denoise = .31; });
    const current = clone(editor.active!.draft); await waitFor(() => !!saved.get("tart:draft:p1"));
    const recovery = saved.get("tart:draft:p1")!; disposePinia(pinia); pinia = createPinia(); setActivePinia(pinia); useWorkspace().projectId = "project";
    await useEditor().open("p1"); await useEditor().recover(true); expect(useEditor().active!.draft).toEqual(current);
    await waitFor(() => !!useEditor().active!.hash); disposePinia(pinia); pinia = createPinia(); setActivePinia(pinia); useWorkspace().projectId = "project";
    const bad = JSON.parse(recovery); bad.recipe.detail.future = 1; bad.draftHash = await recipeHash(bad.recipe); saved.set("tart:draft:p1", JSON.stringify(bad));
    await useEditor().open("p1"); expect(useEditor().active!.recovery).toBeUndefined(); expect(saved.get("tart:draft:p1")).toBe(JSON.stringify(bad));
  });
});
describe("R6 isolated rule assistant", () => {
  it("keeps candidate ticket/image out of editor draft, storage, history, hash and preview", async () => {
    const { editor, assistant, tasks } = await setup(), doc = editor.active!;
    const snapshot = clone(doc); await assistant.generate("NATURAL_BRIGHT"); tasks.set(candidateJob());
    expect(assistant.canApply).toBe(true); expect(assistant.candidate!.previewUrl).toContain("candidate-image");
    expect(doc).toEqual(snapshot); expect(saved.has("tart:draft:p1")).toBe(false); expect(editor.canUndoDraft).toBe(false);
  });
  it("ignores candidate jobs with any wrong identity and accepts the exact ticket only", async () => {
    const { assistant, tasks } = await setup(); await assistant.generate("NATURAL_BRIGHT"); const correct = candidateJob();
    for (const wrong of [{ ...correct, id: "other" }, { ...correct, photoId: "other" }, { ...correct, revisionId: "other" }, ...["basisRevisionId", "draftHash", "renderKey"].map(key => ({ ...correct, request: { ...correct.request, [key]: "other" } }))]) { tasks.set(wrong); expect(assistant.canApply).toBe(false); }
    tasks.set(correct); expect(assistant.canApply).toBe(true);
  });
  it("checks server baseline, applies through one update, and restores exactly with one undo", async () => {
    const { editor, assistant } = await ready(), before = clone(editor.active!.draft), after = clone(assistant.candidate!.recipe);
    const update = vi.spyOn(editor, "update"); vi.mocked(api.photo).mockClear();
    expect(await assistant.apply()).toBe(true); expect(update).toHaveBeenCalledTimes(1); expect(api.photo).toHaveBeenCalledExactlyOnceWith("p1"); expect(editor.active!.draft).toEqual(after);
    expect(await assistant.apply()).toBe(false); editor.undoDraft(); expect(editor.active!.draft).toEqual(before); expect(editor.canUndoDraft).toBe(false);
  });
  it.each(["draft", "busy", "basis", "version", "photo", "project", "document"])("permanently invalidates a ready candidate on %s change", async change => {
    const { editor, assistant } = await ready(), doc = editor.active!;
    if (change === "draft") { editor.color("contrast", .3); editor.undoDraft(); }
    if (change === "busy") { doc.busy = true; doc.busy = false; }
    if (change === "basis") { doc.basisId = "r2"; doc.basisId = "r0"; }
    if (change === "version") { doc.photo.version++; doc.photo.version--; }
    if (change === "photo") { useWorkspace().photoId = "p2"; useWorkspace().photoId = "p1"; }
    if (change === "project") { useWorkspace().projectId = "other"; useWorkspace().projectId = "project"; }
    if (change === "document") editor.documents.p1 = clone(doc);
    expect(assistant.candidate!.state).toBe("stale"); expect(assistant.canApply).toBe(false); expect(await assistant.apply()).toBe(false);
  });
  it("rejects a delayed ticket after edits during generation; fresh planning succeeds", async () => {
    const { editor, assistant, tasks } = await setup(); const pending = deferred<PreviewTicket>(); vi.mocked(api.draft).mockImplementationOnce(() => pending.promise);
    const run = assistant.generate("NATURAL_BRIGHT"); await waitFor(() => !!assistant.candidate!.hash); const c = assistant.candidate!; editor.color("contrast", .3);
    pending.resolve({ previewQuality: "EXACT", jobId: "old", revisionId: "r0", draftHash: c.hash, renderKey: "render" }); await run; expect(assistant.candidate!.state).toBe("stale"); expect(assistant.candidate!.ticket).toBeUndefined();
    await assistant.generate("CLEAR_DETAIL"); tasks.set(candidateJob()); expect(assistant.canApply).toBe(true); expect(assistant.candidate!.sourceRecipe.colorNodes[0]!.params.contrast).toBe(.3);
  });
  it("late failures cannot overwrite a newer ready candidate", async () => {
    const { assistant, tasks } = await setup(), pending = deferred<PreviewTicket>(); vi.mocked(api.draft).mockImplementationOnce(() => pending.promise);
    const old = assistant.generate("NATURAL_BRIGHT"); await waitFor(() => !!assistant.candidate!.hash); await assistant.generate("WARM_PORTRAIT"); tasks.set(candidateJob());
    const identity = assistant.candidate!.id; pending.reject(new Error("old failure")); await old; expect(assistant.candidate!.id).toBe(identity); expect(assistant.canApply).toBe(true);
  });
  it.each(["revision", "version"])("refuses a remote %s change that another tab made", async field => {
    const { editor, assistant } = await ready(), before = clone(editor.active!.draft), remote = clone(photo);
    if (field === "revision") remote.currentRevisionId = "r-other"; else remote.version++;
    vi.mocked(api.photo).mockResolvedValue(remote); expect(await assistant.apply()).toBe(false); expect(assistant.candidate!.state).toBe("stale"); expect(editor.active!.draft).toEqual(before); expect(editor.canUndoDraft).toBe(false);
  });
  it("blocks apply if the draft changes while the remote baseline request is pending", async () => {
    const { editor, assistant } = await ready(), pending = deferred<Photo>(); vi.mocked(api.photo).mockImplementationOnce(() => pending.promise);
    const apply = assistant.apply(); editor.color("contrast", .42); const current = clone(editor.active!.draft); pending.resolve(clone(photo)); expect(await apply).toBe(false); expect(editor.active!.draft).toEqual(current); expect(assistant.candidate!.state).toBe("stale");
  });
  it("leaves the draft untouched on network error and permits a checked retry", async () => {
    const { editor, assistant } = await ready(), before = clone(editor.active!.draft); vi.mocked(api.photo).mockRejectedValueOnce(new Error("offline"));
    expect(await assistant.apply()).toBe(false); expect(editor.active!.draft).toEqual(before); expect(assistant.canApply).toBe(true); expect(await assistant.apply()).toBe(true);
  });
});


describe("colour denoise shared draft", () => {
  it("previews immediately at exact quality, survives mode switching and restores on undo/redo", async () => {
    const { editor } = await setup(); const save = vi.spyOn(api, "save");
    const before = clone(editor.active!.draft);
    editor.setPreviewQuality("FAST");
    editor.update(r => { r.detail.colorDenoise = { method: "CHROMA_LOCAL_V1", amount: .75 }; });
    await waitFor(() => editor.active!.requestedPreviewQuality === "EXACT");
    expect(editor.active!.draft.detail.colorDenoise?.amount).toBe(.75);
    expect(editor.active!.basisId).toBe("r0"); expect(save).not.toHaveBeenCalled();
    useWorkspace().setMode("creative"); expect(editor.active!.draft.detail.colorDenoise?.amount).toBe(.75);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    editor.redoDraft(); expect(editor.active!.draft.detail.colorDenoise?.amount).toBe(.75);
    const hash=await recipeHash(editor.active!.draft); await waitFor(()=>editor.active!.hash===hash);
    await waitFor(()=>saved.has("tart:draft:p1"));
    expect(JSON.parse(saved.get("tart:draft:p1")!).recipe.detail.colorDenoise.amount).toBe(.75);
    expect(save).not.toHaveBeenCalled();
  });
});
