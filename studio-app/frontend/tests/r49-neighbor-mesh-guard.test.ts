import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import type { FaceDetection, GeometryTarget, Job } from "../src/api/types";
import { automaticFaceGuardError, faceAnchorOwnershipError, faceTargets } from "../src/domain/parametric-geometry";
import { faceDetectionError, FACE_MODEL_SHA256 } from "../src/domain/face-detection";
import { LANDMARK_MODEL_SHA256 } from "../src/domain/face-landmarks";
import { clone, recipeHash } from "../src/domain/recipe";
import { api } from "../src/api/client";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { useFaceDetection } from "../src/stores/face-detection";
import { useParametricGeometry } from "../src/stores/parametric-geometry";
import { detection, photoFixture } from "./face-detection.fixture";

// Synthetic geometry: the neighbour's contour extends beyond its detector box.
// This is a collision witness, not photographic quality or independent face labels.
function fixture(width = 1001, height = 1001): FaceDetection {
  const d = detection();
  return { ...d, width, height, detectorWidth: Math.min(width, 1280), detectorHeight: Math.min(height, 1280),
    version: "mediapipe-landmarks-v1", modelSha256: LANDMARK_MODEL_SHA256,
    detectorModelSha256: FACE_MODEL_SHA256, skippedFaces: 0,
    faces: d.faces.map((f, i) => {
      const x = i ? .6 : .2, y = i ? .6 : .2;
      const mesh = Array.from({ length: 478 }, (_, j) => [x + .02 + (j % 20) * .003, y + .02 + Math.floor(j / 20) * .003] as [number, number]);
      if (i) mesh[10] = [.44, .4];
      else { mesh[98] = [.32, .4]; mesh[327] = [.4, .4]; }
      return { ...f, x, y, width: i ? .15 : .3, height: i ? .15 : .3, mesh,
        landmarks: [[x+.03,y+.03],[x+.09,y+.03],[x+.06,y+.06],[x+.04,y+.09],[x+.08,y+.09]] };
    }),
  };
}
function target(d: FaceDetection, amount = .4): GeometryTarget {
  return { ...faceTargets(d.faces[0]!).find(t => t.feature === "NOSE_WIDTH")!, amount };
}
const source = (d: FaceDetection) => ({ sourceSha256: d.sourceSha256, width: d.width, height: d.height });
const guard = (d: FaceDetection, t = target(d)) => automaticFaceGuardError([t], [], d, source(d));
function rotate(d: FaceDetection, count: number) {
  for (let n = 0; n < count; n++) {
    for (const f of d.faces) {
      const { x, y, width, height } = f;
      Object.assign(f, { x: 1-y-height, y: x, width: height, height: width });
      f.mesh = f.mesh!.map(([x,y]) => [1-y,x]);
      f.landmarks = f.landmarks.map(([x,y]) => [1-y,x]);
    }
  }
  return d;
}

describe("R49 neighbour contour outside the detector box", () => {
  it.each([0,1,2,3])("checks the union in direction %i even when both anchors belong to the owner", turns => {
    const d = rotate(fixture(), turns), t = target(d);
    expect(faceDetectionError(d, source(d))).toBe("");
    expect(faceAnchorOwnershipError(t, d, source(d))).toBe("");
    expect(guard(d, t)).toContain("其他已检出人物");
  });
  it("also checks FAST sampling when the full-resolution disk clears the contour", () => {
    const d = fixture(); d.faces[1]!.mesh![10] = [.46,.4];
    // Independent full-size distance: center 402.56, radius 36 + 2.56 + sqrt(2).
    expect(.46*1000 - 402.56).toBeGreaterThan(36 + 2.56 + Math.SQRT2);
    expect(guard(d)).toContain("其他已检出人物");
  });
  it.each([[2001,1001],[1001,2001],[65,97]])("protects the mesh at %ix%i", (w,h) => {
    const d = fixture(w,h); expect(guard(d)).toContain("其他已检出人物");
  });
  it("does not reuse a clear broad phase after the same detection object's mesh changes", () => {
    const d = fixture(), neighbor = d.faces[1]!;
    neighbor.mesh![10] = [.65,.65]; expect(guard(d)).toBe("");
    neighbor.mesh![10] = [.44,.4]; expect(guard(d)).toContain("其他已检出人物");
    neighbor.mesh![10] = [.65,.65]; expect(guard(d)).toBe("");
  });
  it("still protects the detector box when every mesh point is inside it", () => {
    const d = fixture(), n = d.faces[1]!;
    n.mesh = n.mesh!.map(() => [.7,.7]); n.x = .44; n.y = .4; n.width = .31; n.height = .35;
    expect(guard(d)).toContain("其他已检出人物");
  });
  it("preserves neutral and disabled paths and does not collide with the owner's own mesh", () => {
    const d = fixture(); expect(guard(d,target(d,0))).toBe("");
    expect(guard(d,{...target(d),enabled:false})).toBe("");
    d.faces.splice(1); expect(guard(d)).toBe("");
  });
  it("validates current source and mesh before consulting cached bounds", () => {
    const d = fixture(); d.faces[1]!.mesh![10] = [.65,.65]; expect(guard(d)).toBe("");
    d.faces[1]!.mesh![10] = [NaN,.4]; expect(guard(d)).toContain("定位");
    const valid=fixture(); expect(automaticFaceGuardError([target(valid)],[],valid,{...source(valid),sourceSha256:"1".repeat(64)})).toContain("定位");
  });
});

let pinia: ReturnType<typeof createPinia>;
beforeEach(async () => {
  vi.useFakeTimers(); pinia=createPinia(); setActivePinia(pinia);
  vi.stubGlobal("localStorage",{getItem:()=>null,setItem:()=>{},removeItem:()=>{}});
  const ws=useWorkspace(); ws.projectId="project"; ws.mode="studio";
  ws.capabilities={tools:["PARAMETRIC_RESHAPE","FACE_LANDMARKS"].map(toolId=>({toolId,availability:"READY",implementationState:"IMPLEMENTED",reason:""})),worker:{}};
  vi.spyOn(api,"photo").mockImplementation(async id=>clone(photoFixture(id).photo));
  vi.spyOn(api,"revisions").mockImplementation(async id=>({items:[clone(photoFixture(id).revision)]}));
  vi.spyOn(api,"cancel").mockResolvedValue({} as Job);
  await useEditor().open("p1");
});
afterEach(async () => {
  for(const doc of Object.values(useEditor().documents)) if(doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

describe("R49 contour protection through the draft store",()=>{
  it("refuses a nonzero edit atomically while zero anchors remain valid and redo stays available",async()=>{
    const d=fixture(342,512),editor=useEditor(),shape=useParametricGeometry();
    vi.spyOn(useFaceDetection(),"prepareFineDetection").mockResolvedValue({jobId:"fixture-fine",detection:d,isCurrent:()=>true});
    expect(await shape.detect("face-1")).toBe(true);
    const t=shape.targets.find(t=>t.feature==="NOSE_WIDTH")!;
    expect(shape.amount(t.id,0)).toBe(true);
    editor.color("exposureEv",.2);editor.undoDraft();
    const before=editor.active!.draft,copy=clone(before),undo=editor.canUndoDraft;
    expect(editor.canRedoDraft).toBe(true);
    expect(shape.amount(t.id,.4)).toBe(false);
    expect(shape.error).toContain("其他已检出人物");
    expect(editor.active!.draft).toBe(before);expect(editor.active!.draft).toEqual(copy);
    expect(editor.canUndoDraft).toBe(undo);expect(editor.canRedoDraft).toBe(true);
    editor.redoDraft();expect(editor.active!.draft.colorNodes[0]!.params.exposureEv).toBe(.2);
  });
});
