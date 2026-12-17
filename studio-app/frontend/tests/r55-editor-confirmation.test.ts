import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { api } from "../src/api/client";
import type { Photo, Revision, Job } from "../src/api/types";
import { useEditor, type Recovery } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useUi } from "../src/stores/ui";
import { defaultRecipe, clone } from "../src/domain/recipe";

let pinia: ReturnType<typeof createPinia>;
const createdAt = "2026-12-08T00:00:00Z";
function revision(id: string, suffix = "0", parentId: string | null = null): Revision {
  return { id: `${id}-${suffix}`, photoId: id, parentId, seq: Number(suffix) || 0,
    recipeVersion: 2, recipe: defaultRecipe(), recipeHash: "", label: suffix, createdAt };
}
function photo(id: string): Photo {
  const currentRevision = revision(id);
  return { id, photoId: id, projectId: "project", displayName: `${id}.png`,
    importState: "READY", format: "PNG", isRaw: false, width: 600, height: 400,
    orientation: 1, metadata: {}, currentRevisionId: currentRevision.id, currentRevision,
    version: 1, organization: { favorite: false, rating: 0, version: 0 },
    thumbnailArtifactId: "thumb", previewArtifactId: "preview", previewQuality: "EXACT",
    processingState: "READY", createdAt };
}
function recovery(id = "a"): Recovery {
  const recipe = defaultRecipe(); recipe.colorNodes[0]!.params.exposureEv = 1.7;
  return { projectId: "project", photoId: id, basisRevisionId: `${id}-old`,
    draftHash: "recovery-hash", recipe, savedAt: createdAt };
}
beforeEach(() => {
  pinia = createPinia(); setActivePinia(pinia);
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key) };
  vi.stubGlobal("localStorage", storage); vi.stubGlobal("sessionStorage", storage);
  useWorkspace().projectId = "project"; useWorkspace().mode = "studio";
  vi.spyOn(api, "photo").mockImplementation(async id => photo(id));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [revision(id)] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(api, "preview").mockRejectedValue(new Error("test: no preview service"));
  vi.spyOn(api, "draft").mockRejectedValue(new Error("test: no draft service"));
});
afterEach(() => { disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function setup() {
  const editor = useEditor(); await editor.open("b"); await editor.open("a");
  return { editor, a: editor.documents.a!, b: editor.documents.b!, ui: useUi(), ws: useWorkspace() };
}

describe("R55 confirmation belongs to the originating photo and draft", () => {
  it("never applies photo A recovery to photo B after navigation while confirming", async () => {
    const { editor, a, b, ui } = await setup();
    a.recovery = recovery(); const aBefore = clone(a.draft), bBefore = clone(b.draft);
    const operation = editor.recover(true);
    expect(ui.dialog?.title).toBe("草稿基线已变化");
    await editor.open("b"); ui.answer("apply"); await operation;
    expect(b.draft).toEqual(bBefore); expect(a.draft).toEqual(aBefore);
    expect(a.recovery).toBeDefined(); expect(a.dirty).toBe(false); expect(b.dirty).toBe(false);
  });
  it("does not discard an abandoned photo draft when its old undo prompt is answered", async () => {
    const { editor, a, ui } = await setup(); editor.color("exposureEv", .6);
    const before = clone(a.draft), operation = editor.undo();
    await editor.open("b"); ui.answer("discard"); await operation;
    expect(a.draft).toEqual(before); expect(a.dirty).toBe(true);
    await editor.open("a"); expect(editor.canUndoDraft).toBe(true);
  });
  it("does not move a stale historical confirmation after a newer edit", async () => {
    const { editor, a, ui } = await setup(); editor.color("contrast", .3);
    a.history.push(revision("a", "1", a.basisId));
    const move = vi.spyOn(api, "move").mockResolvedValue({ photo: photo("a") });
    const operation = editor.move("a-1"); editor.color("exposureEv", .9);
    const before = clone(a.draft); ui.answer("discard"); await operation;
    expect(move).not.toHaveBeenCalled(); expect(a.draft).toEqual(before); expect(a.dirty).toBe(true);
  });
  it.each(["photo-roundtrip", "mode-roundtrip", "project-roundtrip", "draft-generation", "basis", "version", "busy", "conflict", "replacement-recovery", "replacement-document"])(
    "cancels recovery when %s changes, without resurrecting it", async change => {
      const { editor, a, b, ui, ws } = await setup(); a.recovery = recovery();
      const before = clone(a.draft), otherBefore = clone(b.draft);
      const operation = editor.recover(true);
      if (change === "photo-roundtrip") { await editor.open("b"); await editor.open("a"); }
      if (change === "mode-roundtrip") { ws.setMode("creative"); ws.setMode("studio"); }
      if (change === "project-roundtrip") { ws.projectId = "other"; ws.projectId = "project"; }
      if (change === "draft-generation") a.generation++;
      if (change === "basis") a.basisId = "another-basis";
      if (change === "version") a.photo.version++;
      if (change === "busy") a.busy = true;
      if (change === "conflict") a.conflict = true;
      if (change === "replacement-recovery") a.recovery = { ...recovery(), draftHash: "new-copy" };
      if (change === "replacement-document") editor.documents.a = clone(a);
      expect(ui.dialog).toBeNull(); ui.answer("apply"); await operation;
      expect(a.draft).toEqual(before); expect(b.draft).toEqual(otherBefore);
      expect(a.recovery).toBeDefined(); expect(editor.documents.a!.recovery).toBeDefined();
    },
  );
  it("applies a current recovery to its original photo with one undo and no save", async () => {
    const { editor, a, b, ui } = await setup(); a.recovery = recovery();
    const before = clone(a.draft), otherBefore = clone(b.draft), save = vi.spyOn(api, "save");
    const operation = editor.recover(true); ui.answer("apply"); await operation;
    expect(a.recovery).toBeUndefined(); expect(a.draft.colorNodes[0]!.params.exposureEv).toBe(1.7);
    expect(a.dirty).toBe(true); expect(b.draft).toEqual(otherBefore); expect(save).not.toHaveBeenCalled();
    editor.undoDraft(); expect(a.draft).toEqual(before); expect(editor.canUndoDraft).toBe(false);
    editor.redoDraft(); expect(a.draft.colorNodes[0]!.params.exposureEv).toBe(1.7);
  });
  it("keeps recovery and history when the user explicitly cancels", async () => {
    const { editor, a, ui } = await setup(); a.recovery = recovery(); const before = clone(a);
    const operation = editor.recover(true); ui.answer("cancel"); await operation;
    expect(a).toEqual(before);
  });
  it("does not let a cancelled old watcher dismiss a newer dialog", async () => {
    const { editor, a, ui } = await setup(); a.recovery = recovery();
    const old = editor.recover(true);
    const latest = ui.ask("新操作", "新确认", [{ id: "ok", label: "确定" }, { id: "cancel", label: "取消" }]);
    await editor.open("b"); await old; expect(ui.dialog?.title).toBe("新操作");
    ui.answer("ok"); expect(await latest).toBe("ok"); expect(a.recovery).toBeDefined();
  });
  it.each(["keep", "discard"])("does not resolve another photo's conflict using stale %s", async answer => {
    const { editor, a, b, ui } = await setup(); editor.color("contrast", .2); a.conflict = true;
    const before = clone(a.draft), otherBefore = clone(b.draft);
    vi.mocked(api.photo).mockClear(); vi.mocked(api.revisions).mockClear();
    const operation = editor.resolveConflict(); await editor.open("b"); ui.answer(answer); await operation;
    expect(api.photo).not.toHaveBeenCalled(); expect(api.revisions).not.toHaveBeenCalled();
    expect(a.conflict).toBe(true); expect(a.draft).toEqual(before); expect(b.draft).toEqual(otherBefore);
  });
  it("does not replay photo A's selected history branch into photo B", async () => {
    const { editor, a, b, ui } = await setup();
    a.history.push(revision("a", "1", a.basisId), revision("a", "2", a.basisId));
    const move = vi.spyOn(api, "move"), before = clone(b.draft), operation = editor.redo();
    expect(ui.dialog?.title).toBe("选择历史分支");
    await editor.open("b"); ui.answer("a-1"); await operation;
    expect(move).not.toHaveBeenCalled(); expect(b.draft).toEqual(before); expect(a.basisId).toBe("a-0");
  });
  it("finishes an explicitly confirmed save but skips its follow-up history move after navigation", async () => {
    const { editor, a, b, ui } = await setup(); editor.color("contrast", .4);
    a.history.push(revision("a", "1", a.basisId));
    const savedRevision = { ...revision("a", "2", a.basisId), recipe: clone(a.draft) };
    let finish!: (value: { photo: Photo; revision: Revision }) => void;
    const save = vi.spyOn(api, "save").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const move = vi.spyOn(api, "move");
    const operation = editor.move("a-1"); ui.answer("save");
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await editor.open("b");
    finish({ photo: { ...photo("a"), version: 2, currentRevisionId: savedRevision.id, currentRevision: savedRevision }, revision: savedRevision });
    await operation;
    expect(a.basisId).toBe(savedRevision.id); expect(a.dirty).toBe(false);
    expect(move).not.toHaveBeenCalled(); expect(b.basisId).toBe("b-0"); expect(b.dirty).toBe(false);
  });
  it("keeps a valid history discard confirmation working", async () => {
    const { editor, a, ui } = await setup(); editor.color("contrast", .2);
    const target = revision("a", "1", a.basisId); a.history.push(target);
    const move = vi.spyOn(api, "move").mockResolvedValue({ photo: { ...photo("a"), version: 2,
      currentRevisionId: target.id, currentRevision: target } });
    const operation = editor.move(target.id); ui.answer("discard"); await operation;
    expect(move).toHaveBeenCalledWith("a", 1, target.id);
    expect(a.basisId).toBe(target.id); expect(a.draft).toEqual(target.recipe); expect(a.dirty).toBe(false);
  });
  it("retains normal confirmed undo and conflict recovery behavior", async () => {
    const { editor, a, ui } = await setup(); editor.color("contrast", .5);
    const undo = editor.undo(); ui.answer("discard"); await undo;
    expect(a.dirty).toBe(false); expect(editor.canUndoDraft).toBe(false);
    editor.color("exposureEv", .8); a.conflict = true;
    const operation = editor.resolveConflict(); ui.answer("keep"); await operation;
    expect(a.conflict).toBe(false); expect(a.dirty).toBe(true);
    expect(a.draft.colorNodes[0]!.params.exposureEv).toBe(.8);
  });

});
