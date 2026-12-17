import { ObjectHintStroke } from "../src/domain/object-hint-stroke";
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


describe("bounded source-space hint strokes", () => {
  it("samples equally with sparse and dense pointer events", () => {
    const a=new ObjectHintStroke({x:.3,y:.5},601,401,.01,32),b=new ObjectHintStroke({x:.3,y:.5},601,401,.01,32);
    for(let i=1;i<=40;i++) b.extend({x:.3+i*.002,y:.5});
    a.finish({x:.38,y:.5});b.finish({x:.38,y:.5});
    expect(a.problem).toBeNull();expect(b.points.length).toBe(a.points.length);
    a.points.forEach((p,i)=>{expect(b.points[i].x).toBeCloseTo(p.x,12);expect(b.points[i].y).toBe(p.y);});
  });
  it("uses source pixels for anisotropic photos and includes the endpoint", () => {
    const s=new ObjectHintStroke({x:.3,y:.3},601,401,.01,32);s.finish({x:.35,y:.4});
    expect(s.problem).toBeNull();expect(s.points.at(-1)).toEqual({x:.35,y:.4});
    for(let i=1;i<s.points.length;i++)expect(Math.hypot((s.points[i].x-s.points[i-1].x)*600,(s.points[i].y-s.points[i-1].y)*400)).toBeLessThanOrEqual(4.010001);
  });
  it("does not duplicate a click", () => {
    const s=new ObjectHintStroke({x:.4,y:.4},401,401,.01,32);s.extend({x:.4,y:.4});s.finish({x:.4,y:.4});expect(s.points).toHaveLength(1);
  });
  it("remains bounded for a long stroke and thousands of further events", () => {
    const s=new ObjectHintStroke({x:0,y:0},8000,6000,.001,3);s.extend({x:1,y:1});
    for(let i=0;i<10000;i++)s.extend({x:.5,y:.5});expect(s.problem).toBe("limit");expect(s.points).toHaveLength(4);
  });
  it("rejects a stroke that leaves the image even if it returns", () => {
    const s=new ObjectHintStroke({x:.5,y:.5},600,400,.01,32);s.extend({x:-.1,y:.5});s.finish({x:.5,y:.5});expect(s.problem).toBe("outside");
  });
  it.each([NaN,Infinity,-1,1.1])("rejects invalid coordinates %s", x => {
    const s=new ObjectHintStroke({x,y:.5},600,400,.01,32);expect(s.problem).toBe("outside");expect(s.points).toHaveLength(0);
  });
});
describe("stroke commits are atomic transient hints", () => {
  it("keeps point marking as default and explicitly enables strokes", () => {
    const s=useObjectSelection();expect(s.hintStroke).toBe(false);s.setHintStroke(true);expect(s.hintStroke).toBe(true);s.clearHints();expect(s.hintStroke).toBe(false);
  });
  it("adds a stroke without recipe or history writes", () => {
    const s=mark(),e=useEditor(),before=clone(e.active!.draft),update=vi.spyOn(e,"update");s.setHintRadius(.014);
    expect(s.addHintStroke([{x:.55,y:.5},{x:.6,y:.5}])).toBe(true);expect(s.hints).toHaveLength(3);
    expect(s.hints.slice(1).every(p=>p.radius===.014&&p.kind==='foreground')).toBe(true);
    expect(s.selectedHintIndex).toBe(2);expect(e.active!.draft).toEqual(before);expect(update).not.toHaveBeenCalled();
  });
  it("rejects the entire foreground stroke if one sample leaves the polygon", () => {
    const s=mark(),before=clone(s.hints);expect(s.addHintStroke([{x:.55,y:.5},{x:.1,y:.5}])).toBe(false);
    expect(s.hints).toEqual(before);expect(s.selectedHintIndex).toBe(0);expect(s.error).toContain('本笔未添加');
  });
  it("accepts background strokes outside the rough polygon", () => {
    const s=useObjectSelection();s.setHintTool('background');expect(s.addHintStroke([{x:.1,y:.1},{x:.1,y:.2}])).toBe(true);expect(s.hints.every(p=>p.kind==='background')).toBe(true);
  });
  it("rejects over-budget strokes without a partial commit", () => {
    const s=mark(),before=clone(s.hints);expect(s.addHintStroke(Array.from({length:32},()=>({x:.5,y:.5})))).toBe(false);expect(s.hints).toEqual(before);expect(s.error).toContain('32');
  });
  it("accepts exactly the remaining point budget", () => {
    const s=mark();expect(s.addHintStroke(Array.from({length:31},()=>({x:.5,y:.5})))).toBe(true);expect(s.hints).toHaveLength(32);
  });
  it.each([NaN,Infinity,-.1,1.1])("rejects the entire stroke for invalid sample %s", x => {
    const s=mark(),before=clone(s.hints);expect(s.addHintStroke([{x:.5,y:.5},{x,y:.5}])).toBe(false);expect(s.hints).toEqual(before);
  });
  it("locks stroke mode and commits during refinement", async () => {
    const s=mark(),pending=deferred<ObjectSelectionJob>();vi.mocked(objectSelectionApi.createHinted).mockReturnValue(pending.promise);
    s.setHintStroke(true);const task=s.start();expect(s.busy).toBe(true);s.setHintStroke(false);expect(s.hintStroke).toBe(true);
    expect(s.addHintStroke([{x:.55,y:.5}])).toBe(false);expect(s.hints).toHaveLength(1);pending.resolve(result('FAILED'));await task;
  });
  it("mode switch resets hints without changing the shared draft", () => {
    const s=mark(),before=clone(useEditor().active!.draft);s.setHintStroke(true);useWorkspace().setMode('creative');
    expect(s.hints).toHaveLength(0);expect(s.hintStroke).toBe(false);expect(useEditor().active!.draft).toEqual(before);
  });
});
