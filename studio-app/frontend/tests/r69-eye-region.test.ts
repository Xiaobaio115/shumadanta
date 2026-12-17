import { describe, expect, it } from "vitest";
import type { Photo } from "../src/api/types";
import { reviewFaces } from "../src/domain/culling-faces";
import { originalEyeRegion } from "../src/domain/eye-region";
import { defaultRecipe } from "../src/domain/recipe";
import { faceReviewDetection } from "./culling-faces.fixture";
import { rotateReviewGeometry } from "./culling-roll.fixture";

const source = { photoId: "p1", originalSha256: "0".repeat(64), orientation: 6 };
const analysis = { sourceSha256: source.originalSha256, width: 1000, height: 800 };
function editedPhoto() {
  const recipe = defaultRecipe();
  recipe.source = { ...source };
  recipe.detail.superResolution.enabled = true;
  recipe.detail.denoise = 0.7;
  recipe.colorNodes[0]!.params.exposureEv = 2;
  recipe.framing.flipX = true;
  recipe.framing.rotateQuarterTurns = 3;
  recipe.framing.crop = { x: .1, y: .3, width: .25, height: .5 };
  return { id: "p1", version: 8, width: 1000, height: 800, orientation: 6,
    currentRevisionId: "r8", currentRevision: { id: "r8", photoId: "p1", recipe } } as Photo;
}
const center = { x: .4, y: .4375 };

describe("professional original-eye region", () => {
  it.each([0, 35, 120, -175, 180])("sorts eye centres in upright display space at %s degrees", angle => {
    const detection = rotateReviewGeometry(faceReviewDetection(), angle);
    const mesh = detection.faces[0]!.mesh!;
    const eyes = reviewFaces(detection, detection)[0]!.eyes;
    const order = [[33, 133], [362, 263]].map(([a,b]) => ({
      x: (mesh[a!]![0] + mesh[b!]![0]) / 2, y: (mesh[a!]![1] + mesh[b!]![1]) / 2,
    })).sort((a,b) => a.x - b.x);
    eyes.forEach((eye,i) => {
      expect(eye.center.x).toBeCloseTo(order[i]!.x, 12);
      expect(eye.center.y).toBeCloseTo(order[i]!.y, 12);
    });
  });
  it("uses only original identity from a cropped, mirrored, enlarged and edited revision", () => {
    const photo = editedPhoto(), before = structuredClone(photo);
    const region = originalEyeRegion(photo, "p1", analysis, center);
    expect(region).toEqual({ photoId: "p1", version: 8, basisRevisionId: "r8", center,
      recipe: { ...defaultRecipe(), source },
      bounds: { left: 272, top: 222, width: 256, height: 256, fullWidth: 1000, fullHeight: 800 } });
    expect(region.recipe.source).not.toBe(photo.currentRevision!.recipe.source);
    expect(photo).toEqual(before);
  });
  it.each(["id", "source", "hash", "version", "missing", "orientation", "dimensions", "invalid center"])("rejects mismatched %s", reason => {
    const photo = editedPhoto(), original = photo.currentRevision!.recipe.source!;
    if (reason === "id") photo.id = "p2";
    if (reason === "source") original.photoId = "p2";
    if (reason === "hash") original.originalSha256 = "a".repeat(64);
    if (reason === "version") photo.currentRevisionId = "r9";
    if (reason === "missing") delete photo.currentRevision;
    if (reason === "orientation") original.orientation = 8;
    if (reason === "dimensions") photo.width = 799;
    expect(() => originalEyeRegion(photo, "p1", analysis, reason === "invalid center" ? {x: NaN, y: .5} : center)).toThrow(/定位结果/);
  });
});
