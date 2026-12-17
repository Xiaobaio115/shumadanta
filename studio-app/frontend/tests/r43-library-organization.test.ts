import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { api, ApiError } from "../src/api/client";
import { useWorkspace } from "../src/stores/workspace";
import { useUi } from "../src/stores/ui";
import { photoFixture, deferred } from "./r7.fixture";
import type { Album, Organization } from "../src/api/types";
let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia(); setActivePinia(pinia);
  vi.spyOn(api, "photos").mockResolvedValue({items: [], nextCursor: null});
  vi.spyOn(api, "albums").mockResolvedValue({items: []});
});
afterEach(() => {disposePinia(pinia); vi.restoreAllMocks();});
function setup() {
  const ws = useWorkspace(); ws.projectId = "project";
  const p = photoFixture(), q = {...photoFixture(), id: "p2", photoId: "p2"};
  ws.cache(p); ws.cache(q); ws.photos = [p,q]; ws.selection = [p.id,q.id]; return ws;
}
describe("library organization", () => {
  it("freezes the selected IDs and versions while an atomic batch is pending", async () => {
    const ws = setup(); const pending = deferred<{items: {photoId: string; organization: Organization}[]}>();
    const batch = vi.spyOn(api,"organizeBatch").mockReturnValue(pending.promise);
    const saving = ws.organizeSelection({addTags:["人像"],flag:"PICK"});
    ws.selection = ["p2"];
    expect(await ws.organizeSelection({flag:"REJECT"})).toBe(false);
    expect(batch).toHaveBeenCalledExactlyOnceWith("project",[{photoId:"p1",version:0},{photoId:"p2",version:0}],{addTags:["人像"],flag:"PICK"});
    pending.resolve({items:[{photoId:"p1",organization:{favorite:false,rating:0,version:1,tags:["人像"],flag:"PICK"}}]});
    expect(await saving).toBe(true);expect(ws.photoCache.p1?.organization.tags).toEqual(["人像"]);
    expect(ws.selection).toEqual(["p2"]);expect(ws.organizationBusy).toBe(false);
  });
  it("refreshes conflicting metadata without replaying the rejected edit", async () => {
    const ws = setup(); const batch = vi.spyOn(api,"organizeBatch").mockRejectedValue(new ApiError(409,"VERSION_CONFLICT","conflict"));
    vi.spyOn(api,"photo").mockImplementation(async id=>({...photoFixture(),id,organization:{favorite:true,rating:5,version:3}}));
    expect(await ws.organizeSelection({flag:"PICK"})).toBe(false);
    expect(batch).toHaveBeenCalledTimes(1);expect(ws.photoCache.p1?.organization.version).toBe(3);
    expect(useUi().error).toContain("本批未保存"); expect(ws.organizationBusy).toBe(false);
  });
  it("rejects unknown or cross-project selection instead of silently saving a subset", async () => {
    const ws = setup(); const batch = vi.spyOn(api,"organizeBatch");
    ws.selection.push("missing"); expect(await ws.organizeSelection({flag:"PICK"})).toBe(false);
    ws.selection = ["p1","p2"]; ws.photoCache.p2!.projectId="different";
    expect(await ws.organizeSelection({flag:"PICK"})).toBe(false); expect(batch).not.toHaveBeenCalled();
  });
  it("ignores a delayed album list from a previous project", async () => {
    const ws = setup(); const pending = deferred<{items: Album[]}>();
    vi.mocked(api.albums).mockReturnValueOnce(pending.promise);
    const loading = ws.loadAlbums(); ws.projectId="next";
    pending.resolve({items:[{id:"old",projectId:"project",name:"Old",version:0,photoCount:1}]});
    await loading;expect(ws.albums).toEqual([]);
  });
  it("refreshes the photo list after changing metadata that participates in filters", async () => {
    const ws = setup(); ws.filters.flag="PICK";
    vi.spyOn(api,"organize").mockResolvedValue({favorite:false,rating:0,flag:"REJECT",version:1});
    await ws.organize(ws.photos[0]!,{flag:"REJECT"});
    expect(api.photos).toHaveBeenCalledWith("project",expect.objectContaining({flag:"PICK"}),expect.any(AbortSignal));
    expect(ws.photos).toEqual([]);expect(ws.selection).toEqual(["p1","p2"]);
  });
});
