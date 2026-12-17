import { describe, expect, it } from "vitest";
import { faceDetectionError, faceRetouchLayer, faceSelectionError } from "../src/domain/face-detection";
import { localLayersError } from "../src/domain/mask-validation";
import { defaultRetouch } from "../src/domain/recipe";
import { detection, sourceSha256 } from "./face-detection.fixture";
const source = { sourceSha256, width: 342, height: 512 };
describe("R8 candidate validation and original-coordinate conversion", () => {
  it("preserves source coordinates, default retouch and feather, generates unique IDs", () => {
    const result = detection(); expect(faceDetectionError(result, source)).toBe("");
    const layers = result.faces.map(faceRetouchLayer);
    expect(localLayersError(layers)).toBe("");
    expect(layers[0]).toMatchObject({ kind: "LOCAL_RETOUCH", version: 1, enabled: true, params: defaultRetouch(), mask: { kind: "PROTECTED_RADIAL", version: 1, protection: 1, x1: .16, y1: .14, x2: .4, y2: .39, feather: .5, inverted: false } });
    expect(new Set([...layers, faceRetouchLayer(result.faces[0]!)].map(l => l.id)).size).toBe(3);
  });
  it.each([
    { version: "future" }, { sourceSha256: "1".repeat(64) }, { sourceSha256: "A".repeat(64) }, { modelSha256: "0".repeat(64) },
    { width: 512, height: 342 }, { width: 342.1 }, { detectorWidth: 343 }, { detectorHeight: 1281 }, { detectorWidth: 0 }, { truncated: 1 }, { truncated: true }, { faces: null }, { extra: true },
  ])("rejects invalid result metadata %j", patch => { expect(faceDetectionError({ ...detection(), ...patch }, source)).not.toBe(""); });
  it.each([
    { id: "face-2" }, { confidence: .849 }, { confidence: NaN }, { confidence: Infinity }, { x: -.01 }, { x: .9 }, { y: .9 }, { width: 0 }, { height: 0 }, { width: "0.2" }, { x: true }, { x: NaN }, { landmarks: [] }, { landmarks: [[.1,.2]] }, { landmarks: Array(5).fill([.1,Infinity]) }, { landmarks: Array(5).fill([.1,.2,.3]) }, { extra: true },
  ])("rejects malformed candidate %j", patch => { const value = detection(); Object.assign(value.faces[0]!, patch); expect(faceDetectionError(value, source)).not.toBe(""); });
  it("accepts no-face and truncated 20-face results but rejects reordered confidence or extra faces", () => {
    const value = detection(); value.faces = []; expect(faceDetectionError(value, source)).toBe("");
    value.faces = Array.from({ length: 20 }, (_, i) => ({ ...detection().faces[0]!, id: "face-" + (i + 1) })); value.truncated = true;
    expect(faceDetectionError(value, source)).toBe(""); value.faces.push({ ...value.faces[0]!, id: "face-21" }); expect(faceDetectionError(value, source)).not.toBe("");
    const unsorted = detection(); unsorted.faces[1]!.confidence = .99; expect(faceDetectionError(unsorted, source)).not.toBe("");
  });
  it("does not truncate selections and counts all existing layers against eight", () => {
    expect(faceSelectionError(detection(), ["face-1", "face-2"], 6)).toBe("");
    expect(faceSelectionError(detection(), ["face-1", "face-2"], 7)).toContain("剩余1层");
    expect(faceSelectionError(detection(), ["face-1"], 8)).toContain("剩余0层");
    expect(faceSelectionError(detection(), [], 0)).not.toBe("");
    expect(faceSelectionError(detection(), ["face-1", "face-1"], 0)).not.toBe("");
    expect(faceSelectionError(detection(), ["old-face"], 0)).not.toBe("");
  });
});
