import type { Job, Photo, PreviewTicket, Recipe } from "../api/types";
import { clone, matchesPreview, type PreviewIdentity } from "./recipe";
import { framedSize } from "./super-resolution";
import type { Point } from "./overlay-transform";

export function detailBox(photo: Pick<Photo, "width" | "height" | "orientation">, recipe: Recipe, point: Point) {
  const framed = framedSize(photo, recipe);
  if (!framed || ![point.x, point.y].every(t => t >= 0 && t <= 1)) return null;
  const scale = recipe.detail.superResolution.enabled ? 2 : 1;
  const fullWidth = framed.width * scale, fullHeight = framed.height * scale;
  const start = (t: number, length: number) => Math.max(0, Math.min(length - 256, Math.floor(t * length) - 128));
  return { fullWidth, fullHeight, left: start(point.x, fullWidth), top: start(point.y, fullHeight),
    width: Math.min(256, fullWidth), height: Math.min(256, fullHeight) };
}
export type DetailBox = NonNullable<ReturnType<typeof detailBox>>;

export function detailRecipe(draft: Recipe, bypass: boolean) {
  const recipe = clone(draft);
  if (bypass) {
    recipe.detail.denoise = 0;
    if (recipe.detail.colorDenoise) recipe.detail.colorDenoise.amount = 0;
  }
  return recipe;
}

export function detailArtifact(identity: PreviewIdentity, ticket: PreviewTicket, job: Job, point: Point, box: DetailBox) {
  const region = job.request.detailRegion as Partial<Point> | undefined;
  if (job.type !== "PREVIEW" || !matchesPreview(identity, ticket, job) || ticket.previewQuality !== "EXACT" ||
      job.request.previewQuality !== "EXACT" || job.request.maxEdge !== 256 ||
      region?.x !== point.x || region.y !== point.y || job.artifacts.length !== 1) return null;
  const actual = job.metrics?.detailRegion;
  if (!actual || (Object.keys(box) as (keyof DetailBox)[]).some(key => actual[key] !== box[key])) return null;
  const image = job.artifacts[0];
  return image?.id && image.role === "PREVIEW" && image.mime === "image/png" &&
    image.width === box.width && image.height === box.height ? image.id : null;
}
