import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { api, ApiError } from "../src/api/client";
import { useWorkspace } from "../src/stores/workspace";
import { useUi } from "../src/stores/ui";
import { photoFixture } from "./r7.fixture";
import type { Album, Organization, Photo } from "../src/api/types";

function pending<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const album = (): Album => ({ id: "album", projectId: "project", name: "原相册", version: 0, photoCount: 1 });
const changed: Organization = { favorite: true, rating: 5, version: 1 };
const conflict = () => new ApiError(409, "VERSION_CONFLICT", "conflict");
let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia(); setActivePinia(pinia);
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k) });
  vi.spyOn(api, "photos").mockResolvedValue({ items: [], nextCursor: null });
  vi.spyOn(api, "albums").mockResolvedValue({ items: [] });
  vi.spyOn(api, "photo").mockImplementation(async id => ({ ...photoFixture(), id, photoId: id, organization: changed }));
  const ws = useWorkspace(); ws.projectId = "project";
  const p = photoFixture(), q = { ...photoFixture(), id: "p2", photoId: "p2" };
  ws.cache(p); ws.cache(q); ws.photos = [p, q]; ws.selection = [p.id, q.id]; ws.albums = [album()];
});
afterEach(() => { disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function counts() { return { photos: vi.mocked(api.photos).mock.calls.length, albums: vi.mocked(api.albums).mock.calls.length }; }
function expectCounts(c: ReturnType<typeof counts>) {
  expect(api.photos).toHaveBeenCalledTimes(c.photos); expect(api.albums).toHaveBeenCalledTimes(c.albums);
}

describe("library mutation ownership and conflict recovery", () => {
  it("does not refresh another project or write a late single-photo receipt into its cache", async () => {
    const ws = useWorkspace(), gate = pending<Organization>(); vi.spyOn(api, "organize").mockReturnValue(gate.promise);
    const saving = ws.organize(ws.photoCache.p1!, { favorite: true });
    await ws.openProject("other"); const calls = counts(); gate.resolve(changed); await saving;
    expectCounts(calls); expect(ws.photoCache.p1!.organization.version).toBe(0); expect(ws.organizationBusy).toBe(false);
  });
  it("does not replace the new project's error with a late single-photo failure", async () => {
    const ws = useWorkspace(), gate = pending<Organization>(); vi.spyOn(api, "organize").mockReturnValue(gate.promise);
    const saving = ws.organize(ws.photoCache.p1!, { rating: 5 }); await ws.openProject("other"); useUi().error = "当前项目提示";
    gate.reject(new Error("old failure")); await saving; expect(useUi().error).toBe("当前项目提示");
  });
  it("does not apply a previous visit's batch receipt after returning to the same project", async () => {
    const ws = useWorkspace(), gate = pending<{ items: { photoId: string; organization: Organization }[] }>();
    vi.spyOn(api, "organizeBatch").mockReturnValue(gate.promise);
    const saving = ws.organizeSelection({ rating: 5 }); await ws.openProject("other"); await ws.openProject("project");
    useUi().notice = "当前操作已完成"; const calls = counts(); gate.resolve({ items: [{ photoId: "p1", organization: changed }] });
    expect(await saving).toBe(true); expectCounts(calls); expect(ws.photoCache.p1!.organization.version).toBe(0);
    expect(useUi().notice).toBe("当前操作已完成");
  });
  it("does not start conflict recovery for a batch belonging to a departed project", async () => {
    const ws = useWorkspace(), gate = pending<{ items: { photoId: string; organization: Organization }[] }>();
    vi.spyOn(api, "organizeBatch").mockReturnValue(gate.promise);
    const saving = ws.organizeSelection({ rating: 5 }); await ws.openProject("other"); useUi().error = "当前项目提示";
    const calls = counts(); gate.reject(conflict()); expect(await saving).toBe(false);
    expect(api.photo).not.toHaveBeenCalled(); expectCounts(calls); expect(useUi().error).toBe("当前项目提示");
  });
  it("stops single-photo conflict recovery when navigation happens during the read", async () => {
    const ws = useWorkspace(), gate = pending<Photo>(); vi.spyOn(api, "organize").mockRejectedValue(conflict());
    vi.mocked(api.photo).mockReturnValueOnce(gate.promise); const saving = ws.organize(ws.photoCache.p1!, { rating: 5 });
    await vi.waitFor(() => expect(api.photo).toHaveBeenCalledTimes(1)); await ws.openProject("other"); const calls = counts();
    useUi().error = "当前项目提示"; gate.resolve({ ...photoFixture(), organization: changed }); await saving;
    expectCounts(calls); expect(ws.photoCache.p1!.organization.version).toBe(0); expect(useUi().error).toBe("当前项目提示");
  });
  it("does not fetch remaining conflict photos after leaving a batch's project", async () => {
    const ws = useWorkspace(), gate = pending<Photo>(); vi.spyOn(api, "organizeBatch").mockRejectedValue(conflict());
    vi.mocked(api.photo).mockReturnValueOnce(gate.promise); const saving = ws.organizeSelection({ rating: 5 });
    await vi.waitFor(() => expect(api.photo).toHaveBeenCalledTimes(1)); await ws.openProject("other");
    gate.resolve({ ...photoFixture(), organization: changed }); expect(await saving).toBe(false);
    expect(api.photo).toHaveBeenCalledTimes(1); expect(useUi().error).toBe("");
  });
  it("clears an earlier success receipt when a new batch starts and conflicts", async () => {
    const ws = useWorkspace(); useUi().notice = "已整理 2 张照片";
    vi.spyOn(api, "organizeBatch").mockRejectedValue(conflict());
    expect(await ws.organizeSelection({ rating: 5 })).toBe(false);
    expect(useUi().notice).toBe(""); expect(useUi().error).toContain("本批未保存");
  });
  it("reports an incomplete refresh when reading the conflicting photo fails", async () => {
    const ws = useWorkspace(); vi.spyOn(api, "organize").mockRejectedValue(conflict());
    vi.mocked(api.photo).mockRejectedValueOnce(new Error("read failed")); await ws.organize(ws.photoCache.p1!, { rating: 5 });
    expect(useUi().error).toContain("未能完整刷新"); expect(useUi().error).not.toContain("已刷新");
  });
  it("does not claim batch recovery succeeded when the filtered list refresh fails", async () => {
    const ws = useWorkspace(); vi.spyOn(api, "organizeBatch").mockRejectedValue(conflict());
    vi.mocked(api.photos).mockRejectedValueOnce(new Error("list failed")); expect(await ws.organizeSelection({ rating: 5 })).toBe(false);
    expect(useUi().error).toContain("未能完整刷新"); expect(useUi().error).not.toContain("已刷新");
  });
  it("does not claim conflict recovery succeeded when refreshing albums fails", async () => {
    const ws = useWorkspace(); vi.spyOn(api, "organizeBatch").mockRejectedValue(conflict());
    vi.mocked(api.albums).mockRejectedValueOnce(new Error("albums failed")); await ws.organizeSelection({ rating: 5 });
    expect(useUi().error).toContain("未能完整刷新");
  });
  it("retains the actionable conflict message after a complete current-project refresh", async () => {
    const ws = useWorkspace(); const save = vi.spyOn(api, "organizeBatch").mockRejectedValue(conflict());
    expect(await ws.organizeSelection({ rating: 5 })).toBe(false);
    expect(useUi().error).toContain("本批未保存。已刷新"); expect(save).toHaveBeenCalledTimes(1);
    expect(ws.photoCache.p1!.organization.version).toBe(1); expect(ws.organizationBusy).toBe(false);
  });
  it("does not refresh or replace an error for an album mutation from a previous project", async () => {
    const ws = useWorkspace(), gate = pending<Album>(); vi.spyOn(api, "updateAlbum").mockReturnValue(gate.promise);
    const saving = ws.updateAlbum(album(), { name: "新名称" }); await ws.openProject("other"); const calls = counts();
    useUi().error = "当前项目提示"; gate.reject(conflict()); expect(await saving).toBe(false);
    expectCounts(calls); expect(useUi().error).toBe("当前项目提示");
  });
  it("does not clear a selection from a new visit when an old archive receipt arrives", async () => {
    const ws = useWorkspace(), gate = pending<Album>(); vi.spyOn(api, "updateAlbum").mockReturnValue(gate.promise);
    ws.filters.albumId = "album"; const saving = ws.updateAlbum(album(), { archived: true });
    await ws.openProject("other"); await ws.openProject("project"); ws.filters.albumId = "album";
    const calls = counts(); gate.resolve(album()); expect(await saving).toBe(true);
    expectCounts(calls); expect(ws.filters.albumId).toBe("album");
  });
  it("rejects an album that does not belong to the current project", async () => {
    const ws = useWorkspace(); const update = vi.spyOn(api, "updateAlbum").mockResolvedValue(album());
    expect(await ws.updateAlbum({ ...album(), projectId: "other" }, { name: "wrong project" })).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });
  it("keeps current album archiving and selected-photo refresh working", async () => {
    const ws = useWorkspace(); vi.spyOn(api, "updateAlbum").mockResolvedValue(album()); ws.filters.albumId = "album";
    expect(await ws.updateAlbum(album(), { archived: true })).toBe(true); expect(ws.filters.albumId).toBe("");
    expect(api.photo).toHaveBeenCalledTimes(2); expect(ws.organizationBusy).toBe(false);
  });
  it("does not apply a batch receipt or success notice after disposal", async () => {
    const ws = useWorkspace(), gate = pending<{ items: { photoId: string; organization: Organization }[] }>();
    vi.spyOn(api, "organizeBatch").mockReturnValue(gate.promise); const saving = ws.organizeSelection({ rating: 5 }); ws.$dispose();
    gate.resolve({ items: [{ photoId: "p1", organization: changed }] }); expect(await saving).toBe(true);
    expect(ws.photoCache.p1!.organization.version).toBe(0); expect(useUi().notice).toBe(""); expectCounts({ photos: 0, albums: 0 });
  });
  it("does not dispatch new mutations after disposal", async () => {
    const ws = useWorkspace(); const single = vi.spyOn(api, "organize").mockResolvedValue(changed);
    const batch = vi.spyOn(api, "organizeBatch").mockResolvedValue({ items: [] });
    const update = vi.spyOn(api, "updateAlbum").mockResolvedValue(album()); ws.$dispose();
    await ws.organize(ws.photoCache.p1!, { rating: 5 }); expect(await ws.organizeSelection({ rating: 5 })).toBe(false);
    expect(await ws.updateAlbum(album(), { name: "disposed" })).toBe(false);
    expect(single).not.toHaveBeenCalled(); expect(batch).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled();
  });
});
