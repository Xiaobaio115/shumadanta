import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import { faceDetectionApi, faceLandmarksApi } from "../src/api/face-detection";
import type { FaceCandidate, FaceDetection, FaceDetectionJob, Job } from "../src/api/types";
import { useFaceDetection } from "../src/stores/face-detection";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useMasks } from "../src/stores/masks";
import { clone, recipeHash } from "../src/domain/recipe";
import { FACE_MODEL_SHA256, faceRetouchLayer } from "../src/domain/face-detection";
import { FACE_CONTOURS, LANDMARK_MODEL_SHA256 } from "../src/domain/face-landmarks";
import { detection, photoFixture, sourceSha256 } from "./face-detection.fixture";
let pinia: ReturnType<typeof createPinia>;
import { useBrowMakeup } from "../src/stores/brow-makeup";
import { browFace, browJob } from "./brow-makeup.fixture";
import { lipLayers } from "../src/domain/lip-makeup";
async function apply() {
  const pending=useBrowMakeup().apply();
  await vi.advanceTimersByTimeAsync(200);
  return pending;
}
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
  const ws = useWorkspace(); ws.projectId = "project";
  ws.capabilities = { tools: [
    { toolId: "FACE_LANDMARKS", availability: "READY", implementationState: "IMPLEMENTED", reason: "" },
    { toolId: "FACE_PROTECTION", availability: "READY", implementationState: "IMPLEMENTED", reason: "" },
    { toolId: "FACE_DETECT", availability: "READY", implementationState: "IMPLEMENTED", reason: "" },
  ], worker: {} };
  vi.spyOn(api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  vi.spyOn(api, "draft").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "FAST" });
  vi.spyOn(api, "preview").mockResolvedValue({ jobId: "preview", renderKey: "preview", revisionId: "p1-r0", previewQuality: "EXACT" });
  vi.spyOn(faceDetectionApi, "latest").mockResolvedValue(null);
  vi.spyOn(faceLandmarksApi, "latest").mockResolvedValue(null);
  vi.spyOn(faceDetectionApi, "create").mockResolvedValue(browJob());
  vi.spyOn(faceDetectionApi, "get").mockResolvedValue(browJob());
  vi.spyOn(faceLandmarksApi, "create").mockResolvedValue(browJob());
  vi.spyOn(faceLandmarksApi, "get").mockResolvedValue(browJob());
  await useEditor().open("p1");
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
describe("automatic brow makeup store",()=>{
  it("creates two editable contours in one undo and restores them on redo",async()=>{
    const editor=useEditor(), before=clone(editor.active!.draft);
    expect(await apply()).toBe(true);
    expect(useBrowMakeup().layers).toHaveLength(2);
    expect(useMasks().showOverlay).toBe(false);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(before);
    editor.redoDraft(); expect(useBrowMakeup().layers).toHaveLength(2);
  });
  it("changes colour and intensity live, preserving manually edited geometry and settings",async()=>{
    await apply(); const editor=useEditor(), state=useBrowMakeup();
    editor.update(r=>{ const l=r.localAdjustments[0]!; if(l.mask.kind==="POLYGON") l.mask.points[0]![0]+=.0001; l.enabled=false; });
    const mask=clone(state.layers[0]!.mask), ids=state.layers.map(l=>l.id);
    state.change("#93434b",.7);
    expect(state.layers.map(l=>l.id)).toEqual(ids);
    expect(state.layers.every(l=>l.params.color==="#93434B" && l.params.amount===.7)).toBe(true);
    expect(state.layers[0]!.mask).toEqual(mask); expect(state.layers[0]!.enabled).toBe(false);
    expect(await state.apply()).toBe(true); expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
    editor.undoDraft(); expect(state.amount).toBe(.3);
  });
  it("recognizes restored recipe layers without transient tracking or a model call",async()=>{
    await apply(); const state=useBrowMakeup();
    await useFaceDetection().restoreLatest();
    expect(await state.apply()).toBe(true);
    expect(state.layers).toHaveLength(2); expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
    state.remove(); expect(state.layers).toHaveLength(0);
    expect(state.message).toContain("已移除");
    useEditor().undoDraft(); expect(state.layers).toHaveLength(2);
    expect(state.message).toBe("");
    useEditor().redoDraft(); expect(state.layers).toHaveLength(0);
    expect(state.message).toBe("");
  });
  it("applies both detected faces atomically",async()=>{
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(browJob([browFace(0),browFace(1)]));
    expect(await apply()).toBe(true); expect(useBrowMakeup().layers).toHaveLength(4);
    useEditor().undoDraft(); expect(useBrowMakeup().layers).toHaveLength(0);
  });
  it("rejects insufficient capacity without partial brows",async()=>{
    useEditor().update(r=>{r.localAdjustments=Array.from({length:7},()=>faceRetouchLayer(detection().faces[0]!));});
    expect(await apply()).toBe(false); expect(useBrowMakeup().layers).toHaveLength(0);
    expect(useBrowMakeup().error).toContain("仅剩 1 层"); expect(useMasks().layers).toHaveLength(7);
  });
  it("rejects a degenerate second face without painting the first",async()=>{
    const bad=browFace(1); bad.mesh=Array.from({length:478},()=>[.6,.6]);
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(browJob([browFace(0),bad]));
    expect(await apply()).toBe(false); expect(useBrowMakeup().layers).toHaveLength(0);
  });
  it("does not invent results when no face exists",async()=>{
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(browJob([]));
    expect(await apply()).toBe(false); expect(useBrowMakeup().message).toContain("没有可用");
  });
  it("refuses unavailable localization and invalid parameters",async()=>{
    useWorkspace().capabilities!.tools=[];
    expect(await apply()).toBe(false); expect(faceLandmarksApi.create).not.toHaveBeenCalled();
    expect(useBrowMakeup().change("red",.3)).toBe(false);
    expect(useBrowMakeup().change("#112233",NaN)).toBe(false);
  });
  it("pins the starting photo while latest detection is pending",async()=>{
    let resolve!:(value:FaceDetectionJob|null)=>void;
    vi.mocked(faceLandmarksApi.latest).mockReturnValueOnce(new Promise(r=>{resolve=r;}));
    const pending=useBrowMakeup().apply(); await vi.advanceTimersByTimeAsync(50);
    await useEditor().open("p2"); resolve(browJob()); await vi.advanceTimersByTimeAsync(200);
    expect(await pending).toBe(false); expect(useEditor().active!.photo.id).toBe("p2");
    expect(useMasks().layers).toHaveLength(0); expect(faceLandmarksApi.create).not.toHaveBeenCalled();
  });
  it("drops a completed result after the user changes the draft",async()=>{
    let resolve!:(value:FaceDetectionJob)=>void;
    vi.mocked(faceLandmarksApi.create).mockReturnValueOnce(new Promise(r=>{resolve=r;}));
    const pending=useBrowMakeup().apply(); await vi.advanceTimersByTimeAsync(100);
    useEditor().color("exposureEv",.4); resolve(browJob()); await vi.advanceTimersByTimeAsync(200);
    expect(await pending).toBe(false); expect(useBrowMakeup().error).toContain("草稿已变化");
    expect(useMasks().layers).toHaveLength(0);
  });
  it("does not apply a cancelled request even if it eventually succeeds",async()=>{
    let resolve!:(value:FaceDetectionJob)=>void;
    vi.mocked(faceLandmarksApi.create).mockReturnValueOnce(new Promise(r=>{resolve=r;}));
    const pending=useBrowMakeup().apply(); await vi.advanceTimersByTimeAsync(100);
    const cancel=useFaceDetection().cancel(); resolve(browJob());
    await cancel; await vi.advanceTimersByTimeAsync(200);
    expect(await pending).toBe(false); expect(useMasks().layers).toHaveLength(0);
    expect(api.cancel).toHaveBeenCalledWith("fine-brows");
  });
  it("does not touch existing lips or an unrelated manually drawn tint",async()=>{
    const editor=useEditor(); const others=lipLayers(browFace(),"#BA405B",.5);
    editor.update(r=>{r.localAdjustments.push(...others);});
    expect(await apply()).toBe(true); const state=useBrowMakeup();
    state.change("#79543e",.6); state.configure(false);
    expect(editor.active!.draft.localAdjustments.slice(0,2)).toEqual(others);
    state.remove(); expect(editor.active!.draft.localAdjustments).toEqual(others);
  });
  it("exits range editing when adjusting colour and preserves independent luminance settings",async()=>{
    await apply(); const editor=useEditor(),state=useBrowMakeup(),masks=useMasks();
    editor.update(r=>{const l=r.localAdjustments[0]!;if(l.kind==="LOCAL_TINT")l.params.preserveLuminance=false;});
    state.locate(state.layers[0]!.id); expect(masks.editing).toBe(true);
    const before=clone(state.layers.map(l=>l.mask)); state.change("#4B4745",.65);
    expect(masks.editing).toBe(false); expect(masks.showOverlay).toBe(false);
    expect(state.layers.map(l=>l.params.preserveLuminance)).toEqual([false,true]);
    expect(state.layers.map(l=>l.mask)).toEqual(before);
    state.configure(false); expect(state.layers.every(l=>!l.params.preserveLuminance)).toBe(true);
    editor.undoDraft(); expect(state.layers.map(l=>l.params.preserveLuminance)).toEqual([false,true]);
  });
  it("reports disabled layers without silently re-enabling them",async()=>{
    await apply(); const editor=useEditor(),state=useBrowMakeup();
    editor.update(r=>{r.localAdjustments[0]!.enabled=false;});
    state.change("#655044",0); expect(state.inactive).toBe(true);
    expect(state.layers.map(l=>l.enabled)).toEqual([false,true]); expect(state.amount).toBe(0);
  });
  it("removes dangling background references and can undo the whole removal",async()=>{
    await apply(); const editor=useEditor(),state=useBrowMakeup();
    editor.update(r=>{r.background={mode:"TRANSPARENT",backgroundBlobId:null,foregroundMaskId:state.layers[0]!.id};});
    state.remove(); expect(editor.active!.draft.background.mode).toBe("KEEP");
    editor.undoDraft(); expect(state.layers).toHaveLength(2); expect(editor.active!.draft.background.mode).toBe("TRANSPARENT");
  });
  it("does not create a second request on a repeated click",async()=>{
    let resolve!:(value:FaceDetectionJob)=>void;
    vi.mocked(faceLandmarksApi.create).mockReturnValueOnce(new Promise(r=>{resolve=r;}));
    const pending=useBrowMakeup().apply(); await vi.advanceTimersByTimeAsync(100);
    expect(await useBrowMakeup().apply()).toBe(false); resolve(browJob());
    await vi.advanceTimersByTimeAsync(200); expect(await pending).toBe(true);
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1); expect(useBrowMakeup().layers).toHaveLength(2);
  });
  it("rejects a model failure without adding fallback rectangles",async()=>{
    const failed={...browJob(),state:"FAILED" as const,errorCode:"FACE_LANDMARK_FAILED",detection:null};
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(failed);
    expect(await apply()).toBe(false); expect(useMasks().layers).toHaveLength(0); expect(useBrowMakeup().error).not.toBe("");
  });

});
