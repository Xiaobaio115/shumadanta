import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { api } from "../src/api/client";
import { useWorkspace } from "../src/stores/workspace";
import { useUi } from "../src/stores/ui";
import { photoFixture } from "./r7.fixture";
import type { Album, Photo } from "../src/api/types";

function pending<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const album = (id: string, projectId = "project"): Album => ({ id, projectId, name: id, version: 0, photoCount: 0 });
const photo = (id: string): Photo => ({ ...photoFixture(), id, photoId: id });
let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia(); setActivePinia(pinia);
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k) });
  vi.spyOn(api, "photos").mockResolvedValue({ items: [], nextCursor: null });
  vi.spyOn(api, "albums").mockResolvedValue({ items: [] });
  useWorkspace().projectId = "project";
});
afterEach(() => { disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("library request ownership", () => {
  it("keeps the newest album list when an older response arrives last", async () => {
    const ws = useWorkspace(), old = pending<{ items: Album[] }>();
    vi.mocked(api.albums).mockReturnValueOnce(old.promise).mockResolvedValueOnce({ items: [album("new")] });
    const first = ws.loadAlbums(); await ws.loadAlbums();
    old.resolve({ items: [album("archived")] }); await first;
    expect(ws.albums.map(a => a.id)).toEqual(["new"]);
  });
  it("rejects a response from a previous visit even after returning to that project", async () => {
    const ws = useWorkspace(), old = pending<{ items: Album[] }>();
    vi.mocked(api.albums).mockReturnValueOnce(old.promise);
    const first = ws.loadAlbums();
    await ws.openProject("other");
    vi.mocked(api.albums).mockResolvedValueOnce({ items: [album("current")] });
    await ws.openProject("project");
    old.resolve({ items: [album("old-visit")] }); await first;
    expect(ws.albums.map(a => a.id)).toEqual(["current"]);
  });
  it("does not replace the current error with a superseded album failure", async () => {
    const ws = useWorkspace(), old = pending<{ items: Album[] }>();
    vi.mocked(api.albums).mockReturnValueOnce(old.promise);
    const first = ws.loadAlbums(); await ws.loadAlbums();
    useUi().error = "current message";
    old.reject(new Error("old error")); await first;
    expect(useUi().error).toBe("current message");
  });
  it("keeps current request failures visible", async () => {
    vi.mocked(api.albums).mockRejectedValueOnce(new Error("album unavailable"));
    await useWorkspace().loadAlbums(); expect(useUi().error).toBe("album unavailable");
    vi.mocked(api.photos).mockRejectedValueOnce(new Error("photos unavailable"));
    await useWorkspace().loadPhotos(); expect(useUi().error).toBe("photos unavailable");
    expect(useWorkspace().loading).toBe(false);
  });
  it("does not repopulate a closed project when a request ignores cancellation", async () => {
    const ws = useWorkspace(), old = pending<{ items: Photo[]; nextCursor: string | null }>();
    vi.mocked(api.photos).mockReturnValueOnce(old.promise);
    const first = ws.loadPhotos(); const signal = vi.mocked(api.photos).mock.calls.at(-1)![2]!;
    await ws.openProject("");
    old.resolve({ items: [photo("old")], nextCursor: "old-cursor" }); await first;
    expect(ws.photos).toEqual([]); expect(ws.nextCursor).toBeNull(); expect(ws.loading).toBe(false);
    expect(signal.aborted).toBe(true); expect(ws.photoCache.old).toBeUndefined();
  });
  it("ignores a late photo error after a newer successful request", async () => {
    const ws = useWorkspace(), old = pending<{ items: Photo[]; nextCursor: string | null }>();
    vi.mocked(api.photos).mockReturnValueOnce(old.promise).mockResolvedValueOnce({ items: [photo("new")], nextCursor: null });
    const first = ws.loadPhotos(); await ws.loadPhotos();
    old.reject(new Error("stale photo error")); await first;
    expect(ws.photos.map(p => p.id)).toEqual(["new"]); expect(useUi().error).toBe("");
  });
  it("does not show results for filters changed during the debounce interval", async () => {
    const ws = useWorkspace(), old = pending<{ items: Photo[]; nextCursor: string | null }>();
    vi.mocked(api.photos).mockReturnValueOnce(old.promise);
    const first = ws.loadPhotos(); ws.filters.q = "new search";
    old.resolve({ items: [photo("wrong-search")], nextCursor: "old" }); await first;
    expect(ws.photos).toEqual([]); expect(ws.nextCursor).toBeNull();
  });
  it("does not append a previous filter page into a new search", async () => {
    const ws = useWorkspace(), old = pending<{ items: Photo[]; nextCursor: string | null }>();
    ws.photos = [photo("first")]; ws.nextCursor = "page-two";
    vi.mocked(api.photos).mockReturnValueOnce(old.promise);
    const first = ws.loadPhotos(true); ws.filters.albumId = "other-album";
    old.resolve({ items: [photo("old-page")], nextCursor: null }); await first;
    expect(ws.photos.map(p => p.id)).toEqual(["first"]);
    expect(ws.nextCursor).toBe("page-two");
  });
  it("does not set an old project's new album as the current project's filter", async () => {
    const ws = useWorkspace(), list = pending<{ items: Album[] }>();
    vi.spyOn(api, "createAlbum").mockResolvedValue(album("created"));
    vi.mocked(api.albums).mockReturnValueOnce(list.promise);
    const creating = ws.createAlbum("created"); await vi.waitFor(() => expect(api.albums).toHaveBeenCalledTimes(1));
    await ws.openProject("other"); ws.filters.albumId = "other-selected";
    list.resolve({ items: [album("created")] }); expect(await creating).toBe(true);
    expect(ws.filters.albumId).toBe("other-selected"); expect(ws.albums).toEqual([]);
  });
  it("keeps a newer user album selection while a create refresh is pending", async () => {
    const ws = useWorkspace(), list = pending<{ items: Album[] }>();
    vi.spyOn(api, "createAlbum").mockResolvedValue(album("created"));
    vi.mocked(api.albums).mockReturnValueOnce(list.promise);
    const creating = ws.createAlbum("created"); await vi.waitFor(() => expect(api.albums).toHaveBeenCalledTimes(1));
    ws.filters.albumId = "user-selected";
    list.resolve({ items: [album("created"), album("user-selected")] }); await creating;
    expect(ws.filters.albumId).toBe("user-selected");
  });
  it("selects a newly created album when the project and selection still belong to the request", async () => {
    const ws = useWorkspace(); vi.spyOn(api, "createAlbum").mockResolvedValue(album("created"));
    vi.mocked(api.albums).mockResolvedValueOnce({ items: [album("created")] });
    expect(await ws.createAlbum("created")).toBe(true);
    expect(ws.filters.albumId).toBe("created"); expect(ws.organizationBusy).toBe(false);
  });
  it("does not write album results after the workspace has been disposed", async () => {
    const ws = useWorkspace(), old = pending<{ items: Album[] }>();
    vi.mocked(api.albums).mockReturnValueOnce(old.promise);
    const first = ws.loadAlbums(); ws.$dispose();
    old.resolve({ items: [album("disposed")] }); await first;
    expect(ws.albums).toEqual([]);
  });
});
