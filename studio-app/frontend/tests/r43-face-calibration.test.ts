import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import type { GeometryTarget, Job, ReshapeFeature } from "../src/api/types";
import { FEATURE_INFO, faceTargets, faceAnchorOwnershipError } from "../src/domain/parametric-geometry";
import { clone, recipeHash } from "../src/domain/recipe";
import { FACE_MODEL_SHA256 } from "../src/domain/face-detection";
import { LANDMARK_MODEL_SHA256 } from "../src/domain/face-landmarks";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useFaceDetection } from "../src/stores/face-detection";
import { useParametricGeometry } from "../src/stores/parametric-geometry";
import { detection, photoFixture } from "./face-detection.fixture";

let pinia: ReturnType<typeof createPinia>;
beforeEach(async () => {
  vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  const ws = useWorkspace(); ws.projectId = "project"; ws.mode = "studio";
  ws.capabilities = { tools: ["PARAMETRIC_RESHAPE", "FACE_LANDMARKS"].map(toolId => ({ toolId, availability: "READY", implementationState: "IMPLEMENTED", reason: "" })), worker: {} };
  vi.spyOn(api, "photo").mockImplementation(async id => clone(photoFixture(id).photo));
  vi.spyOn(api, "revisions").mockImplementation(async id => ({ items: [clone(photoFixture(id).revision)] }));
  vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
  await useEditor().open("p1");
});
afterEach(async () => {
  for (const doc of Object.values(useEditor().documents)) if (doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

function facesFixture() {
  const d = detection();
  d.version = "mediapipe-landmarks-v1"; d.modelSha256 = LANDMARK_MODEL_SHA256;
  d.detectorModelSha256 = FACE_MODEL_SHA256; d.skippedFaces = 0;
  d.faces = [0, 1].map(i => {
    const x = .1 + i * .55, y = .1;
    return { id: "face-" + (i + 1), x, y, width: .14, height: .16, confidence: .99 - i * .01,
      landmarks: [[x+.03,y+.04],[x+.10,y+.04],[x+.065,y+.08],[x+.04,y+.12],[x+.09,y+.12]] as [number,number][],
      mesh: Array.from({length:478},(_,j) => [x+.02+(j%20)*.005,y+.02+Math.floor(j/20)*.005] as [number,number]) };
  });
  return d;
}
async function prepare() {
  const d=facesFixture(), state={current:true};
  vi.spyOn(useFaceDetection(), "prepareFineDetection").mockResolvedValue({jobId:"fixture-fine",detection:d,isCurrent:()=>state.current});
  const shape=useParametricGeometry(),editor=useEditor();
  expect(await shape.detect("face-1")).toBe(true); shape.start(shape.targets[0]!.id);
  return {d,state,shape,editor};
}
function rejected(editor:ReturnType<typeof useEditor>,action:()=>boolean) {
  // Keep a pending redo to detect accidental empty commits or undo-stack resets.
  editor.color("exposureEv",.2); editor.undoDraft();
  const draft=editor.active!.draft, copy=clone(draft), undo=editor.canUndoDraft;
  expect(editor.canRedoDraft).toBe(true); expect(action()).toBe(false);
  expect(editor.active!.draft).toBe(draft); expect(editor.active!.draft).toEqual(copy);
  expect(editor.canUndoDraft).toBe(undo); expect(editor.canRedoDraft).toBe(true);
}
describe("R43 face calibration stays with its detected person before strength changes",()=>{
  it.each(["zero","disabled"] as const)("rejects moving a %s target onto the neighbor",async mode=>{
    const {shape,editor}=await prepare();
    if(mode==="disabled")expect(shape.commit({...shape.selected!,enabled:false})).toBe(true);
    rejected(editor,()=>shape.anchor(0,[.70,.18])); expect(shape.error).toContain("其他人物");
  });
  it("rejects moving into empty background as well as a different face",async()=>{
    const {shape,editor}=await prepare();
    rejected(editor,()=>shape.anchor(0,[.45,.7])); expect(shape.error).toContain("当前人物");
  });
  it("accepts a small local correction as one undoable draft edit",async()=>{
    const {shape,editor}=await prepare(), original=clone(editor.active!.draft);
    const [x,y]=shape.selected!.anchors[0]!;
    expect(shape.anchor(0,[x+.002,y+.002])).toBe(true);
    const changed=clone(editor.active!.draft); expect(changed).not.toEqual(original);
    editor.undoDraft(); expect(editor.active!.draft).toEqual(original);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(changed);
    expect(shape.amount(shape.selectedId,.1)).toBe(true);
  });
  it("rejects a stale detection even at zero strength",async()=>{
    const {shape,editor,state}=await prepare();state.current=false;
    rejected(editor,()=>shape.anchor(0,[.18,.18]));expect(shape.error).toContain("对应关系");
  });
  it("rejects missing provenance when calibrating a restored zero target",async()=>{
    const editor=useEditor(),shape=useParametricGeometry(),t=faceTargets(facesFixture().faces[0]!)[0]!;
    editor.update(r=>{r.geometry.targets=[t];});shape.start(t.id);
    rejected(editor,()=>shape.anchor(0,[.18,.18]));expect(shape.error).toContain("对应关系");
  });
  it.each(["feature","group"] as const)("rejects changing the %s at zero strength",async field=>{
    const {shape,editor}=await prepare();
    // A direct commit must obey the same rule as the canvas handler.
    rejected(editor,()=>shape.commit({...shape.selected!,...(field==="feature"?{feature:"WAIST" as const}:{groupId:"face-shape-face-2"})}));
    expect(shape.error).toContain("对应关系");
  });
  it("rejects calibration with incomplete detection",async()=>{
    const {shape,editor,d}=await prepare();d.skippedFaces=1;
    rejected(editor,()=>shape.anchor(0,[.18,.18]));expect(shape.error).toMatch(/完整|变化|对应关系/);
  });
  it("keeps zero, disable, and removal available after provenance expires",async()=>{
    const {shape,editor,state}=await prepare();expect(shape.amount(shape.selectedId,.1)).toBe(true);
    state.current=false;const active=clone(editor.active!.draft);
    expect(shape.amount(shape.selectedId,0)).toBe(true);editor.undoDraft();expect(editor.active!.draft).toEqual(active);
    expect(shape.commit({...shape.selected!,enabled:false})).toBe(true);editor.undoDraft();expect(editor.active!.draft).toEqual(active);
    const id=shape.selectedId;shape.remove();expect(shape.targets.some(t=>t.id===id)).toBe(false);
    editor.undoDraft();expect(editor.active!.draft).toEqual(active);
  });
  it("keeps manual body anchors freely adjustable",()=>{
    const shape=useParametricGeometry();shape.addBody("WAIST");
    expect(shape.anchor(0,[.7,.18])).toBe(true);expect(shape.selected!.anchors[0]).toEqual([.7,.18]);
  });
});

describe("R43 calibration ownership geometry",()=>{
  const source=()=>({sourceSha256:facesFixture().sourceSha256,width:facesFixture().width,height:facesFixture().height});
  it("includes reliable mesh extrema beyond a tight detector box",()=>{
    const d=facesFixture(),face=d.faces[0]!; face.width=.05;face.height=.05;
    expect(faceAnchorOwnershipError(faceTargets(face)[0]!,d,source())).toBe("");
  });
  it("rejects overlapping ownership without assigning to the nearest person",()=>{
    const d=facesFixture();d.faces[1]!.x=.12;d.faces[1]!.y=.12;
    expect(faceAnchorOwnershipError(faceTargets(d.faces[0]!)[0]!,d,source())).toContain("其他人物");
  });
  it("rejects incomplete faces even when the requested anchor is inside the owner",()=>{
    const d=facesFixture();d.skippedFaces=1;
    expect(faceAnchorOwnershipError(faceTargets(d.faces[0]!)[0]!,d,source())).toContain("完整");
  });
  it.each(["hash","dimensions","missing"] as const)("rejects %s detection identity",field=>{
    const d=facesFixture(),s=source();if(field==="hash")s.sourceSha256="b".repeat(64);if(field==="dimensions")s.width++;
    expect(faceAnchorOwnershipError(faceTargets(d.faces[0]!)[0]!,field==="missing"?null:d,s)).toContain("有效定位");
  });
  it("does not adopt a target whose person is absent",()=>{
    const d=facesFixture(),t=faceTargets(d.faces[0]!)[0]!;t.groupId="face-shape-face-9";
    expect(faceAnchorOwnershipError(t,d,source())).toContain("当前人物");
  });
});
