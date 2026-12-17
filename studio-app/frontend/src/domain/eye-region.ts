import type { Photo } from "../api/types";
import type { CullingAnalysis } from "../api/culling";
import type { Point } from "./overlay-transform";
import { defaultRecipe } from "./recipe";
import { detailBox } from "./detail-region";

// Detection coordinates refer to the decoded, upright source, never the saved framing.
export function originalEyeRegion(
  photo: Photo,
  photoId: string,
  analysis: Pick<CullingAnalysis, "sourceSha256" | "width" | "height">,
  center: Point,
) {
  const current = photo.currentRevision,
    source = current?.recipe.source;
  const recipe = defaultRecipe();
  const bounds = detailBox(photo, recipe, center);
  if (
    photo.id !== photoId ||
    !photo.currentRevisionId ||
    current?.id !== photo.currentRevisionId ||
    !source ||
    source.photoId !== photoId ||
    source.originalSha256 !== analysis.sourceSha256 ||
    source.orientation !== photo.orientation ||
    !bounds ||
    bounds.fullWidth !== analysis.width ||
    bounds.fullHeight !== analysis.height
  )
    throw new Error("照片与定位结果不一致，请重新检查人脸。");
  recipe.source = { ...source };
  return {
    photoId,
    version: photo.version,
    basisRevisionId: current.id,
    recipe,
    center,
    bounds,
  };
}
