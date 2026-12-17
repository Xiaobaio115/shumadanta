import { describe, expect, it } from "vitest";
import { protectedFaceMask } from "../src/domain/face-protection";
import { maskError } from "../src/domain/mask-validation";
import { drawnMask, transformedMask, validMask } from "../src/domain/masks";
import { detection } from "./face-detection.fixture";
import type { FaceCandidate, ProtectedRadialMask } from "../src/api/types";
const fresh = () => protectedFaceMask(detection().faces[0]!);
const copy = <T>(v: T): T => structuredClone(v);
describe("R9 protected skin selections", () => {
  it("uses independent three holes per face, source geometry and full protection", () => {
    const [a, b] = detection().faces.map(protectedFaceMask);
    expect(maskError(a)).toBe(""); expect(maskError(b)).toBe("");
    expect(a!.features.map(f => f.id)).toEqual(["eye-1", "eye-2", "mouth"]);
    expect(a!.protection).toBe(1); expect(a!.x1).toBe(.16); expect(b!.x1).toBe(.56);
    a!.features[0]!.x = .99; expect(b!.features[0]!.x).not.toBe(.99);
  });
  it("eyes are inside their full protection cores while brow coverage extends upward", () => {
    const f = detection().faces[0]!, m = protectedFaceMask(f);
    for (let i = 0; i < 2; i++) {
      const p = f.landmarks[i]!, e = m.features[i]!;
      expect(Math.hypot(((p[0] - f.x) / f.width - e.x) / e.rx, ((p[1] - f.y) / f.height - e.y) / e.ry)).toBeLessThan(.65);
      expect(e.y).toBeLessThan((p[1] - f.y) / f.height);
    }
  });
  it("maintains tilted eyes and mouth and accepts a near-edge narrow valid source box", () => {
    const f = copy(detection().faces[0]!); f.landmarks[1]![1] += .025; f.landmarks[4]![1] += .02;
    const m = protectedFaceMask(f); expect(m.features[0]!.angle).toBeGreaterThan(0); expect(m.features[2]!.angle).toBeGreaterThan(0);
    const thin: FaceCandidate = { ...f, x: .96, y: .01, width: .04, height: .25, landmarks: f.landmarks.map(([x,y]) => [.96 + (x-f.x)/f.width*.04, .01+(y-f.y)]) };
    expect(maskError(protectedFaceMask(thin))).toBe("");
  });
  it.each([
    (f: FaceCandidate) => { f.width = .009; },
    (f: FaceCandidate) => { f.landmarks[0] = [0, 0]; },
    (f: FaceCandidate) => { f.landmarks[1] = [...f.landmarks[0]!]; },
    (f: FaceCandidate) => { f.landmarks[4] = [...f.landmarks[3]!]; },
    (f: FaceCandidate) => { f.landmarks[4] = [NaN, .3]; },
  ])("fails closed on unusable points %#", mutate => { const f = copy(detection().faces[0]!); mutate(f); expect(() => protectedFaceMask(f)).toThrow(); });
  it.each(["move", "se", "nw", "n", "s", "e", "w"] as const)("%s changes the outer geometry without detaching the features", handle => {
    const m = fresh(), before = copy(m); const next = transformedMask(m, { x: .2, y: .2 }, { x: .22, y: .21 }, handle) as ProtectedRadialMask;
    expect(next.features).toEqual(before.features); expect(maskError(next)).toBe(""); expect(m).toEqual(before);
  });
  it("moves just one hole in box coordinates, clamps to edges, and never mutates input", () => {
    const m = fresh(), original = copy(m);
    const next = transformedMask(m, {x:0,y:0}, {x:.024,y:-.025}, "feature-eye-1") as ProtectedRadialMask;
    expect(next.x1).toBe(m.x1); expect(next.features[0]!.x).toBeCloseTo(m.features[0]!.x+.1); expect(next.features[0]!.y).toBeCloseTo(m.features[0]!.y-.1);
    expect(next.features.slice(1)).toEqual(m.features.slice(1)); expect(m).toEqual(original);
    const edge = transformedMask(m, {x:0,y:0}, {x:10,y:-10}, "feature-mouth") as ProtectedRadialMask;
    expect(edge.features[2]).toMatchObject({ x:1,y:0 });
    expect(drawnMask(m,{x:.2,y:.1},{x:.8,y:.9})).toMatchObject({ features:m.features });
  });
  it.each([
    { version: true }, { version: 2 }, { protection: -1 }, { protection: Infinity }, { protection: true },
    { features: [] }, { features: [...fresh().features, fresh().features[0]] }, { extra: true }, { feather: NaN }, { x2: .16 },
  ])("rejects malformed mask %j", patch => expect(maskError({ ...fresh(), ...patch })).not.toBe(""));
  it.each([{ id: "eye-2" }, { x: -.01 }, { y: 1.01 }, { rx: .009 }, { ry: 1.01 }, { angle: 181 }, { angle: NaN }, { enabled: 1 }, { extra: true }])("rejects malformed protection hole %j", patch => {
    const m = fresh(); Object.assign(m.features[0]!, patch); expect(maskError(m)).not.toBe("");
  });
  it("retains strict legacy masks, rejecting unknown kind and foreign protection fields", () => {
    const { features, version, protection, ...base } = fresh(); const legacy = { ...base, kind:"RADIAL" as const };
    expect(maskError(legacy)).toBe(""); expect(maskError({...legacy,features})).not.toBe("");
    expect(validMask({...legacy,kind:"FUTURE"} as never)).toBe(false);
    expect(transformedMask(legacy,{x:0,y:0},{x:.1,y:0},"feature-mouth")).toBeNull();
  });
});
