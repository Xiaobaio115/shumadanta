import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import { objectSelectionApi } from "../src/api/object-selection";
import type { Job, ObjectSelectionJob } from "../src/api/types";
import { useObjectSelection } from "../src/stores/object-selection";
import { useEditor } from "../src/stores/editor";
import { useMasks } from "../src/stores/masks";
import { useWorkspace } from "../src/stores/workspace";
import { clone, recipeHash } from "../src/domain/recipe";
import { photoFixture, sourceSha256 } from "./face-detection.fixture";

let pinia: ReturnType<typeof createPinia>;
const points: [number, number][] = [[.4, .3], [.6, .3], [.7, .5], [.5, .7], [.3, .5]];
function result(state: ObjectSelectionJob["state"] = "SUCCEEDED"): ObjectSelectionJob {
  return { jobId: "object-1", photoId: "p1", state, progress: state === "SUCCEEDED" ? 1 : .2,
    errorCode: state === "FAILED" ? "OBJECT_NOT_FOUND" : null,
    selection: state === "SUCCEEDED" ? { version: "grabcut-object-v1", sourceSha256,
      width: 342, height: 512, points: clone(points), areaRatio: .1, iterations: 5, inputPointCount: 4 } : null };
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { resolve, promise };
}
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
  const ws = useWorkspace(); ws.projectId = "project"; ws.mode = "studio";
  ws.capabilities = { tools: [{ toolId: "OBJECT_REFINE", availability: "READY", implementationState: "IMPLEMENTED", reason: "" }], worker: {} };
  ws.capabilities.tools.push({ toolId: "OBJECT_REFINE_HINTS", availability: "READY", implementationState: "IMPLEMENTED", reason: "" });
  vi.spyOn(api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(api, "draft").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "FAST" });
  vi.spyOn(api, "preview").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "EXACT" });
  vi.spyOn(objectSelectionApi, "create").mockResolvedValue(result());
  vi.spyOn(objectSelectionApi, "createHinted").mockResolvedValue(hinted());
  vi.spyOn(objectSelectionApi, "get").mockResolvedValue(result());
  await useEditor().open("p1");
  useMasks().addPolygon();
  useMasks().setPolygon([[.2, .2], [.8, .2], [.8, .8], [.2, .8]]);
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});


function hinted(count=1): ObjectSelectionJob {
  const value=result();
  value.selection={...value.selection!, version:"grabcut-object-v3", holes:[], inputHintCount:count};
  return value;
}
function mark() {
  const store=useObjectSelection(); store.setHintTool("foreground");
  expect(store.addHint(.5,.5)).toBe(true); return store;
}

describe("explicit object hint ownership and draft isolation",()=>{
  it("keeps markers outside the recipe and consumes them in one undoable refinement",async()=>{
    const editor=useEditor(), before=clone(editor.active!.draft), update=vi.spyOn(editor,"update"), store=mark();
    expect(editor.active!.draft).toEqual(before); expect(update).not.toHaveBeenCalled();
    expect(await store.start()).toBe(true);
    expect(objectSelectionApi.create).not.toHaveBeenCalled();
    expect(objectSelectionApi.createHinted).toHaveBeenCalledWith("p1",before.localAdjustments[0]!.mask.kind==="POLYGON"?before.localAdjustments[0]!.mask.points:[],[{kind:"foreground",x:.5,y:.5,radius:.008}]);
    expect(update).toHaveBeenCalledTimes(1); expect(store.hints).toEqual([]); expect(store.hintTool).toBeNull();
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
  });
  it("keeps the v2 no-hint API unchanged",async()=>{
    const store=useObjectSelection(); await store.start();
    expect(objectSelectionApi.create).toHaveBeenCalled(); expect(objectSelectionApi.createHinted).not.toHaveBeenCalled();
  });
  it.each(["legacy","wrongCount","wrongPoints","invalidHoles"])("rejects %s response without consuming markers",async kind=>{
    const store=mark(), before=clone(useEditor().active!.draft), value=hinted();
    if(kind==="legacy") value.selection=result().selection;
    if(kind==="wrongCount") (value.selection as any).inputHintCount=2;
    if(kind==="wrongPoints") value.selection!.inputPointCount=12;
    if(kind==="invalidHoles") (value.selection as any).holes=[[[.9,.9],[.95,.9],[.9,.95]]];
    vi.mocked(objectSelectionApi.createHinted).mockResolvedValue(value);
    expect(await store.start()).toBe(false); expect(useEditor().active!.draft).toEqual(before);expect(store.hints).toHaveLength(1);expect(store.error).not.toBe("");
  });
  it.each(["INVALID_OBJECT_HINTS","OBJECT_HINTS_UNSATISFIED"])("retains correction inputs after %s",async code=>{
    const store=mark(), before=clone(useEditor().active!.draft);
    vi.mocked(objectSelectionApi.createHinted).mockResolvedValue({...result("FAILED"),errorCode:code});
    expect(await store.start()).toBe(false);expect(useEditor().active!.draft).toEqual(before);expect(store.hints).toHaveLength(1);expect(store.error).toContain("原选区");
  });
  it.each(["mode","photo","layer","geometry","basis"])("clears markers and rejects late results after %s changes",async change=>{
    const store=mark(), pending=deferred<ObjectSelectionJob>();vi.mocked(objectSelectionApi.createHinted).mockReturnValue(pending.promise);
    const originalDoc=useEditor().active!;
    const started=store.start();
    if(change==="mode")useWorkspace().mode="creative";
    if(change==="photo")useWorkspace().photoId="p2";
    if(change==="layer")useMasks().addPolygon();
    if(change==="geometry")useMasks().setPolygon([[.1,.1],[.7,.1],[.7,.8],[.1,.8]]);
    if(change==="basis")useEditor().active!.basisId="different";
    const before=clone(originalDoc.draft);pending.resolve(hinted());
    expect(await started).toBe(false);expect(originalDoc.draft).toEqual(before);expect(store.hints).toEqual([]);
  });
  it("blocks new markers while a task is running, retaining them on cancel",async()=>{
    const store=mark();vi.mocked(objectSelectionApi.createHinted).mockResolvedValue(result("RUNNING"));await store.start();
    store.setHintTool("background");expect(store.addHint(.55,.55)).toBe(false);store.clearHints();store.removeHint(0);expect(store.hints).toHaveLength(1);
    await store.cancel();expect(store.hints).toHaveLength(1);expect(store.busy).toBe(false);
  });
  it("cannot silently drop hints when its worker capability disappears",async()=>{
    const store=mark();useWorkspace().capabilities!.tools=useWorkspace().capabilities!.tools.filter(t=>t.toolId!=="OBJECT_REFINE_HINTS");
    expect(store.canApply).toBe(false);expect(await store.start()).toBe(false);expect(objectSelectionApi.create).not.toHaveBeenCalled();expect(store.hints).toHaveLength(1);
  });
  it("keeps prompts professional and bounds their count, radius and coordinates",()=>{
    const store=mark();const original=store.hintRadius;store.setHintRadius(NaN);store.setHintRadius(.06);expect(store.hintRadius).toBe(original);
    expect(store.addHint(NaN,.5)).toBe(false);expect(store.addHint(.05,.05)).toBe(false);
    for(let i=1;i<32;i++)expect(store.addHint(.5,.5)).toBe(true);expect(store.addHint(.5,.5)).toBe(false);
    store.removeHint(31);expect(store.hints).toHaveLength(31);store.clearHints();expect(store.hints).toEqual([]);
    useWorkspace().mode="creative";store.setHintTool("foreground");expect(store.marking).toBe(false);expect(store.addHint(.5,.5)).toBe(false);
  });
  it("a stale hinted create cannot cancel a new identical deduplicated job",async()=>{
    const store=mark(), old=deferred<ObjectSelectionJob>(), next=deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.createHinted).mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const first=store.start();await store.cancel();const second=store.start();old.resolve(result("RUNNING"));await first;
    expect(api.cancel).not.toHaveBeenCalled();next.resolve(result("RUNNING"));await second;expect(api.cancel).not.toHaveBeenCalled();
  });
  it("different hints never share deferred cancellation ownership",async()=>{
    const store=mark(), old=deferred<ObjectSelectionJob>(), next=deferred<ObjectSelectionJob>();
    vi.mocked(objectSelectionApi.createHinted).mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const first=store.start();await store.cancel();store.clearHints();store.setHintTool("background");store.addHint(.52,.52);
    const second=store.start();old.resolve(result("RUNNING"));await first;expect(api.cancel).toHaveBeenCalledWith("object-1");
    next.resolve({...result("RUNNING"),jobId:"object-2"});await second;expect(api.cancel).not.toHaveBeenCalledWith("object-2");
  });
});
