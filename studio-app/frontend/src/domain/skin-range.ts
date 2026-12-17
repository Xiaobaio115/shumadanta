import type { SelectionMask, SkinRange } from "../api/types";
export function defaultSkinRange(mask: SelectionMask): SkinRange {
  if (mask.kind === "POLYGON") {
    const [x, y] = mask.points.reduce((acc, p) => [acc[0] + p[0] / mask.points.length, acc[1] + p[1] / mask.points.length] as [number, number], [0, 0] as [number, number]);
    return { version: 1, enabled: true, sampleX: x, sampleY: y, tolerance: .08, softness: .5 };
  }
  return { version: 1, enabled: true,
    sampleX: mask.kind === "BRUSH" || mask.kind === "ALPHA" ? .5 : mask.x1 + (mask.x2-mask.x1)*.3,
    sampleY: mask.kind === "BRUSH" || mask.kind === "ALPHA" ? .5 : mask.y1 + (mask.y2-mask.y1)*.62,
    tolerance: .08, softness: .5 };
}
export function skinRangeError(v: unknown): string {
  const fail = "肤色取样参数无效：坐标0–100%，色度容差1–30%，过渡5–100%。";
  if (!v || typeof v !== "object" || Array.isArray(v)) return fail;
  const p = v as Record<string, unknown>, keys = ["version", "enabled", "sampleX", "sampleY", "tolerance", "softness"];
  const valid = (k: string, low: number, high: number) => typeof p[k] === "number" && Number.isFinite(p[k]) && p[k] >= low && p[k] <= high;
  return Object.keys(p).length === keys.length && keys.every(k => Object.hasOwn(p,k)) && p.version === 1 && typeof p.enabled === "boolean" && valid("sampleX",0,1) && valid("sampleY",0,1) && valid("tolerance",.01,.3) && valid("softness",.05,1) ? "" : fail;
}
