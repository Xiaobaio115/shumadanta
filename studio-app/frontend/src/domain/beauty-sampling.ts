/** Pick an actual patch on one cheek; never average coordinates across the nose.
 * This is a bounded color-consensus heuristic, not skin classification. Only the
 * coordinate is persisted. The worker still samples the edited layer input with
 * the existing v1 skin-range math, keeping saved recipes reproducible.
 */
import type { FaceCandidate } from "../api/types";
import { FACE_CONTOURS } from "./face-landmarks";
import { CHEEK_POINTS, cheekSample } from "./beauty";
export interface BeautyRaster { width: number; height: number; data: Uint8ClampedArray }
export interface CheekSample { x: number; y: number }
export interface BeautySample { sample: CheekSample; method: "consensus" | "geometry" }
export const CHEEK_REGIONS = [[205, 50, 101, 123, 187], [425, 280, 330, 352, 411]] as const;

export function representativeCheek(face: FaceCandidate, raster: BeautyRaster | null,
  sourceWidth: number, sourceHeight: number, overlapsFace = false): BeautySample {
  const fallback = { sample: cheekSample(face), method: "geometry" as const };
  if (!raster || !face.mesh || face.mesh.length !== 478 || !Number.isInteger(raster.width) || !Number.isInteger(raster.height) ||
      raster.width < 1 || raster.height < 1 || raster.width * raster.height > 2560000 ||
      raster.data.length !== raster.width * raster.height * 4 ||
      !Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth < 1 || sourceHeight < 1 ||
      Math.abs(raster.width / raster.height / (sourceWidth / sourceHeight) - 1) > .02) return fallback;
  // Match the geometry-selected cheek, including on a turned face. If that
  // point was a fallback, do not invent a different anatomical region.
  const side = CHEEK_POINTS.findIndex(id => {
    const p = face.mesh![id]; return !!p && Math.abs(p[0] - fallback.sample.x) < 1e-8 && Math.abs(p[1] - fallback.sample.y) < 1e-8;
  });
  if (side < 0) return fallback;
  const { width, height, data } = raster;
  // Match the full-resolution worker's patch footprint on this proxy, including
  // its 16px cap. A tiny face must not sample a larger patch just because the
  // browser preview is smaller than the original.
  const radius = Math.min(16, Math.max(1, Math.floor(.005 * Math.min(sourceWidth, sourceHeight) + .5)));
  const rx = Math.max(0, Math.round(radius * width / sourceWidth));
  const ry = Math.max(0, Math.round(radius * height / sourceHeight));
  type Patch = { point: CheekSample; cb: number; cr: number; lumaSpread: number };
  const mesh = face.mesh;
  function readPatches(indices: readonly number[]): Patch[] {
    const patches: Patch[] = [];
    for (const id of indices) {
      const p = mesh[id];
      if (!p || !p.every(Number.isFinite) || p[0] < face.x + face.width * .1 || p[0] > face.x + face.width * .9 ||
          p[1] < face.y + face.height * .1 || p[1] > face.y + face.height * .9 ||
          p.some(v => v < 0 || v > 1) || patches.some(s => Math.hypot((s.point.x-p[0])*width, (s.point.y-p[1])*height) < 1)) continue;
      const cx = Math.min(width - 1, Math.floor(p[0] * width)), cy = Math.min(height - 1, Math.floor(p[1] * height));
      let luma = 0, lumaSquared = 0;
      let cb = 0, cr = 0, alpha = 0, pixels = 0, clipped = 0;
      for (let y = Math.max(0, cy-ry); y <= Math.min(height-1, cy+ry); y++) {
        for (let x = Math.max(0, cx-rx); x <= Math.min(width-1, cx+rx); x++) {
          const i = (y*width+x)*4, a = data[i+3]! / 255;
          const r = data[i]!, g = data[i+1]!, b = data[i+2]!, luminance = .299*r + .587*g + .114*b;
          cb += .564*(b-luminance)/255*a; cr += .713*(r-luminance)/255*a;
          if (overlapsFace) { luma += luminance*a; lumaSquared += luminance*luminance*a; }
          alpha += a; pixels++;
          if (Math.min(r,g,b) >= 245 || Math.max(r,g,b) <= 10) clipped += a;
        }
      }
      if (alpha < pixels*.9 || clipped > alpha*.25) continue;
      const lumaSpread = Math.sqrt(Math.max(0, lumaSquared/alpha - (luma/alpha)**2));
      patches.push({point:{x:p[0],y:p[1]}, cb:cb/alpha, cr:cr/alpha, lumaSpread});
    }
    return patches;
  }
  const samples = readPatches(CHEEK_REGIONS[side]!);
  // Fewer than three distinct opaque, non-clipped patches cannot establish a
  // majority. Keep the old location without changing tolerance or protection.
  if (samples.length < 3) return fallback;
  let best = samples[0]!, bestScore = Infinity;
  for (const sample of samples) {
    const score = samples.reduce((sum, other) => sum + Math.hypot(sample.cb-other.cb, sample.cr-other.cr), 0);
    if (score < bestScore - 1e-10) { best = sample; bestScore = score; }
  }
  // A medoid can still straddle a glasses rim. Consult lower cheek tissue
  // only for a mixed patch on intersecting faces. Two spatially independent
  // low-contrast patches must agree in chroma, with no skin-tone cutoff.
  if (overlapsFace && best.lumaSpread >= 20 && rx >= 1 && ry >= 1) {
    const lower = readPatches(side === 0 ? [216, 212, 202] : [436, 432, 422])
      .filter(patch => patch.lumaSpread <= Math.min(12, best.lumaSpread / 2));
    const backed = lower.filter(patch => lower.some(other =>
      Math.hypot(patch.cb-other.cb, patch.cr-other.cr) <= .025 &&
      (Math.abs(patch.point.x-other.point.x)*width > 2*rx+1 ||
       Math.abs(patch.point.y-other.point.y)*height > 2*ry+1)));
    if (backed.length) best = backed[0]!;
  }
  return {sample:best.point, method:"consensus"};
}

/** Intersecting face ovals enable the extra check for high-contrast cheek patches. */
export function overlappingBeautyFaces(faces: FaceCandidate[]): Set<string> {
  const bounds = faces.map(face => {
    const points = face.mesh?.length === 478 ? FACE_CONTOURS.oval.map(i=>face.mesh![i]!) : [];
    if (!points.length || points.some(p=>!p || !p.every(Number.isFinite)))
      return {id:face.id,x1:face.x,y1:face.y,x2:face.x+face.width,y2:face.y+face.height};
    return {id:face.id,x1:Math.min(...points.map(p=>p[0])),y1:Math.min(...points.map(p=>p[1])),x2:Math.max(...points.map(p=>p[0])),y2:Math.max(...points.map(p=>p[1]))};
  });
  const overlaps = new Set<string>();
  for(let i=0;i<bounds.length;i++) for(let j=i+1;j<bounds.length;j++) {
    const a=bounds[i]!,b=bounds[j]!;
    if (Math.max(a.x1,b.x1)<Math.min(a.x2,b.x2) && Math.max(a.y1,b.y1)<Math.min(a.y2,b.y2)) {overlaps.add(a.id);overlaps.add(b.id);}
  }
  return overlaps;
}
