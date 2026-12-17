import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import type { BackgroundSource, Capabilities, ImportResult, Job, Photo } from "../src/api/types";
import { clone, recipeHash } from "../src/domain/recipe";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useMasks } from "../src/stores/masks";
import { useImageBackground } from "../src/stores/image-background";
import { useUi } from "../src/stores/ui";
import { photoFixture } from "./face-detection.fixture";
let pinia: ReturnType<typeof createPinia>;
const source: BackgroundSource = { photoId: "bg", blobId: "blob", displayName: "海边.png", thumbnailArtifactId: "thumb" };
const imported = { photoIds: ["bg"], rejected: [] } as unknown as ImportResult;
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const upload = () => useImageBackground().importFile(new File(["x"], "海边.png"), useMasks().selectedId);
const changes = ["photo", "project", "mode", "mask", "draft", "baseline", "capability", "unmount"] as const;
async function changeOwner(change: typeof changes[number]) {
  const ws = useWorkspace(), editor = useEditor();
  if (change === "photo") await editor.open("p2");
  if (change === "project") ws.projectId = "other";
  if (change === "mode") ws.mode = "creative";
  if (change === "mask") useMasks().selectedId = "";
  if (change === "draft") editor.color("exposureEv", .7);
  if (change === "baseline") editor.baselineEpoch++;
  if (change === "capability") ws.capabilities = null;
  if (change === "unmount") useImageBackground().cancelPending();
}
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
  const ws = useWorkspace(); ws.projectId = "project"; ws.mode = "studio";
  ws.capabilities = { tools: [{ toolId: "IMAGE_BACKGROUND", availability: "READY" }] } as Capabilities;
  vi.spyOn(api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job); vi.spyOn(useUi(), "ask").mockResolvedValue("apply");
  vi.spyOn(api, "backgroundSources").mockResolvedValue({ items: [source] });
  await useEditor().open("p1"); useMasks().add("BRUSH"); await useImageBackground().refresh();
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
describe("background request ownership", () => {
  it.each(changes)("releases upload immediately on %s and ignores late failure", async change => {
    const old = deferred<ImportResult>(); vi.spyOn(useWorkspace(), "importFiles").mockReturnValueOnce(old.promise);
    const bg = useImageBackground(), pending = upload(); expect(bg.importing).toBe(true);
    await changeOwner(change); const recipe = clone(useEditor().documents.p1!.draft);
    expect(bg.importing).toBe(false); bg.message = "当前操作提示";
    old.reject(new Error("旧上传失败")); await pending;
    expect(bg.message).toBe("当前操作提示"); expect(useEditor().documents.p1!.draft).toEqual(recipe);
  });
  it.each(changes)("never applies a late upload after %s", async change => {
    const old = deferred<ImportResult>(); vi.spyOn(useWorkspace(), "importFiles").mockReturnValueOnce(old.promise);
    const pending = upload(); await changeOwner(change); old.resolve(imported); await pending;
    expect(useEditor().documents.p1!.draft.background.mode).toBe("KEEP");
  });
  it.each(["success", "failure"] as const)("old %s cannot release a newer upload", async outcome => {
    const old = deferred<ImportResult>(), fresh = deferred<ImportResult>();
    const imports = vi.spyOn(useWorkspace(), "importFiles").mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const bg = useImageBackground(), first = upload(); bg.cancelPending(); const second = upload();
    const message = bg.message; expect(imports).toHaveBeenCalledTimes(2);
    if (outcome === "success") old.resolve(imported); else old.reject(new Error("old failure"));
    await first; expect(bg.importing).toBe(true); expect(bg.message).toBe(message);
    fresh.resolve(imported); await second;
    expect(bg.importing).toBe(false); expect(useEditor().active!.draft.background.mode).toBe("IMAGE");
    expect(bg.message).toContain("背景已进入草稿");
  });
  it("ignores an old decode error after changing draft", async () => {
    const decoded = deferred<Photo>(); vi.spyOn(useWorkspace(), "importFiles").mockResolvedValue(imported);
    vi.mocked(api.photo).mockImplementation(id => id === "bg" ? decoded.promise : Promise.resolve(clone(photoFixture(id).photo)));
    const bg = useImageBackground(), pending = upload(); await Promise.resolve();
    useEditor().color("exposureEv", .4); bg.message = "新草稿";
    decoded.resolve({ ...photoFixture("bg").photo, importState: "FAILED" }); await pending;
    expect(bg.message).toBe("新草稿"); expect(bg.importing).toBe(false);
  });
  it("settles sleeping poll on cancellation without waiting for timer", async () => {
    vi.spyOn(useWorkspace(), "importFiles").mockResolvedValue(imported);
    vi.mocked(api.photo).mockResolvedValue({ ...photoFixture("bg").photo, importState: "PENDING" } as Photo);
    let settled = false; const pending = upload().then(() => { settled = true; });
    await setImmediate(); useImageBackground().cancelPending(); await setImmediate();
    expect(settled).toBe(true); await pending;
  });
  it.each(["success", "failure"] as const)("drops stale list %s on project switch without another refresh", async outcome => {
    const old = deferred<{ items: BackgroundSource[] }>(); vi.mocked(api.backgroundSources).mockReturnValueOnce(old.promise);
    const bg = useImageBackground(), pending = bg.refresh(); useWorkspace().projectId = "other";
    expect(bg.sources).toEqual([]); expect(bg.loading).toBe(false); bg.message = "新项目";
    if (outcome === "success") old.resolve({ items: [source] }); else old.reject(new Error("旧项目列表失败"));
    await pending; expect(bg.sources).toEqual([]); expect(bg.message).toBe("新项目");
  });
  it("cached sources cannot be selected after project switch", () => {
    const bg = useImageBackground(); useWorkspace().projectId = "other"; bg.select(source, useMasks().selectedId);
    expect(bg.sources).toEqual([]); expect(useEditor().active!.draft.background.mode).toBe("KEEP");
  });
  it("late list failure does not overwrite a newer background selection", async () => {
    const old = deferred<{ items: BackgroundSource[] }>(); vi.mocked(api.backgroundSources).mockReturnValueOnce(old.promise);
    const bg = useImageBackground(), pending = bg.refresh(); bg.sources = [source]; bg.select(source, useMasks().selectedId);
    const message = bg.message; old.reject(new Error("旧列表失败")); await pending; expect(bg.message).toBe(message);
  });
  it("a newer manual background wins over unfinished upload", async () => {
    const old = deferred<ImportResult>(); vi.spyOn(useWorkspace(), "importFiles").mockReturnValueOnce(old.promise);
    const bg = useImageBackground(), pending = upload(); bg.select(source, useMasks().selectedId);
    const recipe = clone(useEditor().active!.draft), message = bg.message; old.resolve(imported); await pending;
    expect(useEditor().active!.draft).toEqual(recipe); expect(bg.message).toBe(message);
  });
  it.each(["success", "failure"] as const)("reselecting the same background ignores late upload %s", async outcome => {
    const old = deferred<ImportResult>(); vi.spyOn(useWorkspace(), "importFiles").mockReturnValueOnce(old.promise);
    const replacement: BackgroundSource = { ...source, photoId: "bg-new", blobId: "blob-new", displayName: "new.png" };
    vi.mocked(api.backgroundSources).mockResolvedValue({ items: [source, replacement] });
    const bg = useImageBackground(), editor = useEditor(), foreground = useMasks().selectedId;
    bg.select(source, foreground);
    const draft = editor.active!.draft, recipe = clone(draft);
    const pending = bg.importFile(new File(["x"], "new.png"), foreground);
    expect(bg.importing).toBe(true);
    bg.select(source, foreground);
    const message = bg.message;
    expect(editor.active!.draft).toBe(draft);
    expect(message).toContain("背景已进入草稿");
    expect.soft(bg.importing).toBe(false);
    if (outcome === "success") old.resolve({ ...imported, photoIds: [replacement.photoId] });
    else old.reject(new Error("旧上传失败"));
    await pending;
    expect.soft(editor.active!.draft).toBe(draft);
    expect.soft(editor.active!.draft).toEqual(recipe);
    expect.soft(bg.message).toBe(message);
    expect(bg.importing).toBe(false);
  });
  it("current upload error is visible and retry works", async () => {
    vi.spyOn(useWorkspace(), "importFiles").mockRejectedValueOnce(new Error("当前上传失败")).mockResolvedValue(imported);
    await upload(); expect(useImageBackground().message).toBe("当前上传失败"); expect(useImageBackground().importing).toBe(false);
    await upload(); expect(useEditor().active!.draft.background.mode).toBe("IMAGE");
  });
  it("successful import makes one undoable draft edit and does not save history", async () => {
    const editor = useEditor(), before = clone(editor.active!.draft), basis = editor.active!.basisId;
    vi.spyOn(useWorkspace(), "importFiles").mockResolvedValue(imported); await upload();
    expect(editor.active!.basisId).toBe(basis); expect(editor.active!.draft.background.mode).toBe("IMAGE");
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before); editor.redoDraft(); expect(editor.active!.draft.background.mode).toBe("IMAGE");
  });
});
