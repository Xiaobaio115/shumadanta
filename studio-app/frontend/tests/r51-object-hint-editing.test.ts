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

describe("individual object hint edits", () => {
  it("selects, moves and resizes without draft or history writes", () => {
    const s=mark(), e=useEditor(), before=clone(e.active!.draft), update=vi.spyOn(e,"update");
    expect(s.selectedHintIndex).toBe(0);expect(s.updateHint(0,{x:.55,y:.45,radius:.015})).toBe(true);
    expect(s.selectedHint).toEqual({kind:"foreground",x:.55,y:.45,radius:.015});
    expect(e.active!.draft).toEqual(before);expect(update).not.toHaveBeenCalled();
  });
  it.each([{x:-.1},{x:1.1},{x:NaN},{y:Infinity},{radius:0},{radius:.051},{radius:NaN}])("rejects invalid edits %o atomically", patch => {
    const s=mark(), before=clone(s.hints);expect(s.updateHint(0,patch)).toBe(false);expect(s.hints).toEqual(before);
  });
  it("rejects a foreground point outside the lasso", () => {
    const s=mark(), before=clone(s.hints);expect(s.updateHint(0,{x:.1,radius:.02})).toBe(false);
    expect(s.hints).toEqual(before);expect(s.error).toContain("粗圈内部");
  });
  it("allows background points outside the lasso and at the border", () => {
    const s=useObjectSelection();s.setHintTool("background");s.addHint(.1,.1);
    expect(s.updateHint(0,{x:0,y:1})).toBe(true);expect(s.hints[0]).toMatchObject({x:0,y:1});
  });
  it.each([-1,32,.5,NaN])("rejects update index %s", index => {
    const s=mark(), before=clone(s.hints);expect(s.updateHint(index,{x:.6})).toBe(false);expect(s.hints).toEqual(before);
  });
  it("deletes chosen points and preserves selected identity", () => {
    const s=optIn();s.addHint(.55,.5);s.addHint(.6,.5);expect(s.selectHint(2)).toBe(true);
    s.removeHint(0);expect(s.selectedHintIndex).toBe(1);expect(s.selectedHint?.x).toBe(.6);expect(s.fineConnections).toBe(true);
    s.removeHint(1);expect(s.selectedHintIndex).toBe(0);expect(s.selectedHint?.x).toBe(.55);
    s.removeHint(0);expect(s.selectedHintIndex).toBe(-1);expect(s.selectedHint).toBeNull();expect(s.fineConnections).toBe(false);
  });
  it("choosing an add tool selects a new mark", () => {
    const s=mark();s.setHintTool("background");expect(s.selectedHintIndex).toBe(-1);expect(s.hints).toHaveLength(1);
    s.addHint(.1,.1);expect(s.selectedHintIndex).toBe(1);s.selectHint(0);expect(s.selectedHint?.kind).toBe("foreground");
  });
  it("locks edits during refinement and retains marks after failure", async () => {
    const s=mark(), pending=deferred<ObjectSelectionJob>();vi.mocked(objectSelectionApi.createHinted).mockReturnValue(pending.promise);
    const run=s.start(), before=clone(s.hints);expect(s.busy).toBe(true);
    expect(s.updateHint(0,{x:.6})).toBe(false);expect(s.selectHint(-1)).toBe(false);s.removeHint(0);expect(s.hints).toEqual(before);
    pending.resolve({...result("FAILED"),errorCode:"OBJECT_HINTS_UNSATISFIED"});await run;
    expect(s.hints).toEqual(before);expect(s.updateHint(0,{x:.6})).toBe(true);
  });
  it("submits edited coordinates through the existing protocol", async () => {
    const s=mark();s.updateHint(0,{x:.6,y:.55,radius:.02});const expected=clone(s.hints);
    await s.start();expect(objectSelectionApi.createHinted).toHaveBeenCalledWith("p1",expect.any(Array),expected);
  });
  it("clears transient selection on mode and geometry changes", () => {
    const s=mark(), ws=useWorkspace();ws.mode="creative";expect(s.hints).toHaveLength(0);expect(s.selectedHintIndex).toBe(-1);
    expect(s.updateHint(0,{x:.6})).toBe(false);ws.mode="studio";s.setHintTool("foreground");s.addHint(.5,.5);
    useMasks().setPolygon([[.1,.1],[.9,.1],[.9,.9],[.1,.9]]);expect(s.selectedHint).toBeNull();expect(s.selectedHintIndex).toBe(-1);
  });
  it("rejects edits after capability loss without discarding points", () => {
    const s=mark(), before=clone(s.hints);useWorkspace().capabilities!.tools=useWorkspace().capabilities!.tools.filter(t=>t.toolId!=="OBJECT_REFINE_HINTS");
    expect(s.updateHint(0,{x:.6})).toBe(false);expect(s.hints).toEqual(before);
  });
});
