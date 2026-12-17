import type { Crop, Photo, Recipe } from "../api/types";
import { normalizeCrop } from "./recipe";
import { sourceDimensions } from "./reshape";
export const SUPER_RESOLUTION_MODEL = "fsrcnn-x2-v1" as const;
export function framedSize(photo: Pick<Photo, "width" | "height" | "orientation">, recipe: Recipe) {
  const { width: w, height: h } = sourceDimensions(photo, { width: 0, height: 0 });
  if (!w || !h) return null;
  const c = recipe.framing.crop;
  const left = Math.min(w - 1, Math.floor(c.x * w)), top = Math.min(h - 1, Math.floor(c.y * h));
  let width = Math.min(w, Math.max(left + 1, Math.ceil((c.x + c.width) * w))) - left;
  let height = Math.min(h, Math.max(top + 1, Math.ceil((c.y + c.height) * h))) - top;
  if (recipe.framing.rotateQuarterTurns % 2) [width, height] = [height, width];
  return { width, height };
}

type Source = Pick<Photo, "width" | "height" | "orientation" | "isRaw" | "format">;
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function positiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// Match the static checks in studio_worker.super_resolution.check_output.
// Live free RAM is checked by the worker at render time only.
function outputLimit(status: unknown, photo: Source, sourcePixels: number) {
  if (!record(status) || status.online !== true || !Array.isArray(status.workers)) return null;
  const decoder = photo.isRaw ? "RAW" : photo.format;
  let best: { pixels: number; cropPixels: number; reason: "memory" | "pixels" } | null = null;
  let sourceRejected = false;
  for (const worker of status.workers) {
    if (!record(worker) || !Array.isArray(worker.decoders) || !worker.decoders.includes(decoder)) continue;
    const caps = worker.capabilities;
    if (!Array.isArray(caps) || !["SUPER_RESOLUTION", "PREVIEW", "EXPORT"].every(c => caps.includes(c))) continue;
    const limits = record(worker.runtime) && worker.runtime.limits;
    // A compatible worker of unknown capacity may accept the job. Don't block it.
    if (!record(limits) || !positiveInt(limits.max_pixels)) return null;
    // Decode checks the full source before framing; cropping cannot rescue it.
    if (sourcePixels > limits.max_pixels) {
      sourceRejected = true;
      continue;
    }
    const outputCropLimit = Math.floor(limits.max_pixels / 4);
    const memoryCropLimit = positiveInt(limits.memory_bytes)
      ? Math.floor((limits.memory_bytes - 192 * 1024 ** 2 - sourcePixels * (photo.isRaw ? 64 : 32)) / 64)
      : Infinity;
    const cropPixels = Math.max(0, Math.min(outputCropLimit, memoryCropLimit));
    if (!best || cropPixels > best.cropPixels) best = {
      pixels: cropPixels * 4,
      cropPixels,
      reason: memoryCropLimit < outputCropLimit ? "memory" : "pixels",
    };
  }
  return best ?? (sourceRejected ? { pixels: 0, cropPixels: 0, reason: "source" as const } : null);
}

// Shrink around the current crop's centre. Test the actual integer pixel box
// after normalization, since floor/ceil can add a row or column at the limit.
function centerFit(photo: Source, draft: Recipe, limit: number) {
  const c = draft.framing.crop;
  let low = Math.max(.01 / c.width, .01 / c.height), high = 1;
  if (low > high) return null;
  let fit: { crop: Crop; width: number; height: number } | null = null;
  for (let i = 0; i < 30; i++) {
    const scale = i === 0 ? low : (low + high) / 2;
    const width = c.width * scale, height = c.height * scale;
    const crop = normalizeCrop({ x: c.x + (c.width - width) / 2, y: c.y + (c.height - height) / 2, width, height });
    const size = framedSize(photo, { ...draft, framing: { ...draft.framing, crop } });
    if (size && size.width * size.height <= limit) {
      fit = { crop, ...size };
      low = scale;
    } else if (!fit) return null;
    else high = scale;
  }
  return fit;
}

export function superResolutionPlan(photo: Source, recipe: Recipe, status: unknown) {
  const size = framedSize(photo, recipe);
  if (!size || !photo.width || !photo.height) return null;

  const sourcePixels = photo.width * photo.height;
  const limit = outputLimit(status, photo, sourcePixels);
  const cropPixels = size.width * size.height;
  const outputPixels = cropPixels * 4;
  const blocked = !!limit && (limit.reason === "source" || cropPixels > limit.cropPixels);
  const fit = blocked && limit && limit.reason !== "source" && limit.cropPixels > 0 ? centerFit(photo, recipe, limit.cropPixels) : null;
  return { ...size, sourcePixels, cropPixels, outputPixels, blocked, limit, fit };
}
