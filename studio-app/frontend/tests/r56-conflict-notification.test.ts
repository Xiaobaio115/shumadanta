import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { api, ApiError } from "../src/api/client";
import type { Photo, Revision, Job } from "../src/api/types";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useUi } from "../src/stores/ui";
import { defaultRecipe, clone } from "../src/domain/recipe";

let pinia: ReturnType<typeof createPinia>;
const conflictMessage = "照片已更改，请刷新并保留草稿";
const conflict = () => new ApiError(409, "PHOTO_VERSION_CONFLICT", conflictMessage);
function photo(id: string): Photo {
  const currentRevision: Revision = { id: `${id}-0`, photoId: id, parentId: null,
    seq: 0, recipeVersion: 2, recipe: defaultRecipe(), recipeHash: "", label: "导入",
    createdAt: "2026-12-08T00:00:00Z" };
  return { id, photoId: id, projectId: "project", displayName: `${id}.png`,
    importState: "READY", processingState: "IDLE", createdAt: "2026-12-08T00:00:00Z", format: "PNG", isRaw: false, width: 600, height: 400,
    orientation: 1, metadata: {}, currentRevisionId: currentRevision.id, currentRevision,
    version: 1, organization: { favorite: false, rating: 0, version: 0 },
    thumbnailArtifactId: "thumb", previewArtifactId: "preview", previewQuality: "EXACT" };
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
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [photo(id).currentRevision!] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(api, "preview").mockRejectedValue(new Error("test: no preview service"));
  vi.spyOn(api, "draft").mockRejectedValue(new Error("test: no draft service"));
  vi.spyOn(api, "save").mockRejectedValue(conflict());
});
afterEach(() => { disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function setup() {
  const editor = useEditor(); await editor.open("a"); editor.color("exposureEv", .8);
  expect(await editor.save()).toBe(false);
  expect(editor.active!.conflict).toBe(true); expect(useUi().error).toBe(conflictMessage);
  return { editor, doc: editor.active!, ui: useUi() };
}
async function resolve(answer: string) {
  const operation = useEditor().resolveConflict(); useUi().answer(answer); await operation;
}

describe("R56 resolved conflict notification ownership", () => {
  it.each(["keep", "discard"])("clears only the resolved save conflict after %s", async answer => {
    const { doc, ui } = await setup(); const draft = clone(doc.draft);
    ui.notice = "其他操作提示"; await resolve(answer);
    expect(doc.conflict).toBe(false); expect(ui.error).toBe("");
    expect(ui.notice).toBe("其他操作提示"); expect(doc.dirty).toBe(answer === "keep");
    expect(doc.draft).toEqual(answer === "keep" ? draft : doc.base);
    expect(api.save).toHaveBeenCalledTimes(1);
  });
  it("clears a history-move conflict after refreshing its baseline", async () => {
    const editor = useEditor(); await editor.open("a");
    const doc = editor.active!, target = { ...photo("a").currentRevision!, id: "a-1", seq: 1 };
    doc.history.push(target); vi.spyOn(api, "move").mockRejectedValue(conflict());
    await editor.move(target.id); expect(useUi().error).toBe(conflictMessage);
    expect(doc.conflict).toBe(true); await resolve("discard");
    expect(doc.conflict).toBe(false); expect(useUi().error).toBe("");
  });
  it.each(["cancel", "navigate"])("retains the conflict and error after %s", async action => {
    const { editor, doc, ui } = await setup(); const draft = clone(doc.draft);
    const operation = editor.resolveConflict();
    if (action === "navigate") await editor.open("b");
    ui.answer(action === "cancel" ? "cancel" : "keep"); await operation;
    expect(doc.conflict).toBe(true); expect(doc.draft).toEqual(draft); expect(ui.error).toBe(conflictMessage);
  });
  it.each(["fail", "assign", "same-fail", "same-assign"])("preserves a newer unrelated error via %s", async action => {
    const { ui } = await setup(); const newer = action.startsWith("same") ? conflictMessage : "另一张照片导出失败";
    if (action.endsWith("assign")) ui.error = newer; else ui.fail(new Error(newer));
    await resolve("keep"); expect(ui.error).toBe(newer);
  });
  it("does not resurrect a manually dismissed error", async () => {
    const { ui } = await setup(); ui.error = ""; await resolve("keep"); expect(ui.error).toBe("");
  });
  it("preserves a newer error arriving during the refresh request", async () => {
    const { editor, ui } = await setup(); let finish!: (value: Photo) => void;
    const request = vi.mocked(api.photo).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const operation = editor.resolveConflict(); ui.answer("keep");
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    ui.error = "新导出失败"; finish(photo("a")); await operation;
    expect(request).toHaveBeenCalled(); expect(ui.error).toBe("新导出失败"); expect(editor.active!.conflict).toBe(false);
  });
  it("reports failed refresh and clears it only when that conflict is successfully retried", async () => {
    const { doc, ui } = await setup(); const draft = clone(doc.draft);
    vi.mocked(api.photo).mockRejectedValueOnce(new Error("刷新失败：连接中断"));
    await resolve("keep"); expect(doc.conflict).toBe(true); expect(doc.draft).toEqual(draft);
    expect(ui.error).toBe("刷新失败：连接中断");
    await resolve("keep"); expect(doc.conflict).toBe(false); expect(ui.error).toBe("");
  });
  it("keeps an unsupported server-recipe error visible until a valid refresh", async () => {
    const { doc, ui } = await setup(); const bad = photo("a"); bad.currentRevision!.recipeVersion = 999;
    vi.mocked(api.photo).mockResolvedValueOnce(bad); await resolve("keep");
    expect(doc.conflict).toBe(true); expect(ui.error).toContain("服务器版本无法");
    await resolve("discard"); expect(doc.conflict).toBe(false); expect(ui.error).toBe("");
  });
  it("resolving photo A cannot clear photo B's conflict with identical wording", async () => {
    const { editor, ui } = await setup(); await editor.open("b"); editor.color("contrast", .2);
    await editor.save(); expect(editor.active!.conflict).toBe(true);
    await editor.open("a"); await resolve("keep"); expect(ui.error).toBe(conflictMessage);
    expect(editor.documents.b!.conflict).toBe(true);
    await editor.open("b"); await resolve("keep"); expect(ui.error).toBe("");
  });
  it("does not clear a new save failure after the conflict was already resolved", async () => {
    const { editor, ui } = await setup(); await resolve("keep");
    vi.mocked(api.save).mockRejectedValueOnce(new Error("保存失败：磁盘空间不足"));
    expect(await editor.save()).toBe(false); expect(ui.error).toBe("保存失败：磁盘空间不足");
  });
});


describe("R56 notification identity", () => {
  it("allows only the current error owner to dismiss a notification", () => {
    const ui = useUi(), old = ui.fail(new Error("失败")), current = ui.fail(new Error("失败"));
    expect(ui.clearError(old)).toBe(false); expect(ui.error).toBe("失败");
    expect(ui.clearError(current)).toBe(true); expect(ui.error).toBe("");
    expect(ui.clearError(current)).toBe(false);
  });
  it("keeps direct assignments and Pinia patches compatible with scoped dismissal", () => {
    const ui = useUi(), ticket = ui.fail("失败"); ui.$patch({ error: "失败" });
    expect(ui.clearError(ticket)).toBe(false); expect(ui.error).toBe("失败");
    ui.error = ""; expect(ui.error).toBe(""); expect(ui.clearError(undefined)).toBe(false);
  });
  it("does not share notification identities between store instances", () => {
    const old = useUi().fail("失败"); const another = createPinia(); setActivePinia(another);
    const ui = useUi(), ticket = ui.fail("失败");
    expect(ui.clearError(old)).toBe(false); expect(ui.clearError(ticket)).toBe(true);
    disposePinia(another); setActivePinia(pinia);
  });
});
