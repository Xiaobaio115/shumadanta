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
  ws.capabilities.tools.push({ toolId: "OBJECT_REFINE_FINE_HINTS", availability: "READY", implementationState: "IMPLEMENTED", reason: "" });
  vi.spyOn(objectSelectionApi, "createFineHinted").mockResolvedValue(fine());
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


function fine(): ObjectSelectionJob {
  const value=hinted();
  value.selection={...value.selection!,version:"grabcut-object-v4",holes:[],inputHintCount:1};
  return value;
}
function optIn() {const s=mark();s.setFineConnections(true);return s;}

describe("optional fine connections stay bound to explicit inputs",()=>{
  it("defaults to v3 and changes no draft when the option is toggled",async()=>{
    const store=mark(),before=clone(useEditor().active!.draft);
    expect(store.fineConnections).toBe(false);
    store.setFineConnections(true);expect(store.fineConnections).toBe(true);
    expect(useEditor().active!.draft).toEqual(before);
    store.setFineConnections(false);expect(await store.start()).toBe(true);
    expect(objectSelectionApi.createHinted).toHaveBeenCalled();
    expect(objectSelectionApi.createFineHinted).not.toHaveBeenCalled();
  });
  it("applies only matching v4 once, undo restores the exact rough mask",async()=>{
    const store=optIn(),editor=useEditor(),before=clone(editor.active!.draft),update=vi.spyOn(editor,"update");
    expect(await store.start()).toBe(true);
    expect(objectSelectionApi.createFineHinted).toHaveBeenCalledWith("p1",[[.2,.2],[.8,.2],[.8,.8],[.2,.8]],[{kind:"foreground",x:.5,y:.5,radius:.008}]);
    expect(objectSelectionApi.createHinted).not.toHaveBeenCalled();expect(update).toHaveBeenCalledTimes(1);
    expect(store.hints).toEqual([]);expect(store.fineConnections).toBe(false);
    editor.undoDraft();expect(editor.active!.draft).toEqual(before);
  });
  it.each(["v3","wrongHintCount","wrongPoints","wrongSource"])("rejects %s response and retains retry inputs",async kind=>{
    const store=optIn(),before=clone(useEditor().active!.draft),value=fine();
    if(kind==="v3") value.selection=hinted().selection;
    if(kind==="wrongHintCount") (value.selection as any).inputHintCount=2;
    if(kind==="wrongPoints") value.selection!.inputPointCount=5;
    if(kind==="wrongSource") value.selection!.sourceSha256="b".repeat(64);
    vi.mocked(objectSelectionApi.createFineHinted).mockResolvedValue(value);
    expect(await store.start()).toBe(false);expect(useEditor().active!.draft).toEqual(before);
    expect(store.hints).toHaveLength(1);expect(store.fineConnections).toBe(true);
  });
  it.each(["OBJECT_HINTS_UNSATISFIED","OBJECT_SELECTION_TOO_COMPLEX"])("keeps the option and hints after %s",async errorCode=>{
    const store=optIn(),before=clone(useEditor().active!.draft);
    vi.mocked(objectSelectionApi.createFineHinted).mockResolvedValue({...result("FAILED"),errorCode});
    expect(await store.start()).toBe(false);expect(useEditor().active!.draft).toEqual(before);
    expect(store.hints).toHaveLength(1);expect(store.fineConnections).toBe(true);
  });
  it.each(["mode","photo","geometry"])("ignores late fine results after %s",async change=>{
    const store=optIn(),pending=deferred<ObjectSelectionJob>(),doc=useEditor().active!;
    vi.mocked(objectSelectionApi.createFineHinted).mockReturnValue(pending.promise);
    const work=store.start();
    if(change==="mode")useWorkspace().mode="creative";
    if(change==="photo")useWorkspace().photoId="p2";
    if(change==="geometry")useMasks().setPolygon([[.1,.1],[.7,.1],[.7,.8],[.1,.8]]);
    const before=clone(doc.draft);pending.resolve(fine());
    expect(await work).toBe(false);expect(doc.draft).toEqual(before);
    expect(store.hints).toEqual([]);expect(store.fineConnections).toBe(false);
  });
  it("cannot downgrade silently when the fine worker disappears",async()=>{
    const store=optIn();useWorkspace().capabilities!.tools=useWorkspace().capabilities!.tools.filter(t=>t.toolId!=="OBJECT_REFINE_FINE_HINTS");
    expect(store.canApply).toBe(false);expect(await store.start()).toBe(false);
    expect(objectSelectionApi.createFineHinted).not.toHaveBeenCalled();expect(objectSelectionApi.createHinted).not.toHaveBeenCalled();
    expect(store.hints).toHaveLength(1);expect(store.fineConnections).toBe(true);
    store.setFineConnections(false);expect(await store.start()).toBe(true);
  });
  it("cancels ownership when fine capability is lost in flight",async()=>{
    const store=optIn(),pending=deferred<ObjectSelectionJob>(),before=clone(useEditor().active!.draft);
    vi.mocked(objectSelectionApi.createFineHinted).mockReturnValue(pending.promise);
    const work=store.start();useWorkspace().capabilities!.tools=useWorkspace().capabilities!.tools.filter(t=>t.toolId!=="OBJECT_REFINE_FINE_HINTS");
    pending.resolve(fine());expect(await work).toBe(false);
    expect(useEditor().active!.draft).toEqual(before);expect(store.fineConnections).toBe(true);expect(store.hints).toHaveLength(1);
  });
  it("requires marks and prevents changing the option while running",async()=>{
    const store=useObjectSelection();store.setFineConnections(true);expect(store.fineConnections).toBe(false);
    mark();store.setFineConnections(true);
    vi.mocked(objectSelectionApi.createFineHinted).mockResolvedValue(result("RUNNING"));await store.start();
    store.setFineConnections(false);expect(store.fineConnections).toBe(true);
    await store.cancel();store.clearHints();expect(store.fineConnections).toBe(false);
  });
});
