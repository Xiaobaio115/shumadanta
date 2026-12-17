import type {
  Recipe,
  ColorParams,
  RetouchParams,
  Crop,
  Job,
  PreviewTicket,
} from "../api/types";
export const zeroColor = (): ColorParams => ({
  exposureEv: 0,
  temperatureOffset: 0,
  tint: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
});
export const defaultRetouch = (): RetouchParams => ({ amount: .35, radius: .006, detailProtection: .65 });
export const retouchFields = [
  { key: "amount", label: "柔肤强度", min: 0, max: 100, step: 1 },
  { key: "radius", label: "柔肤半径", min: .1, max: 3, step: .1 },
  { key: "detailProtection", label: "细节保护", min: 0, max: 100, step: 1 },
] as const;
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export function defaultRecipe(): Recipe {
  return {
    schemaVersion: 2,
    pipelineVersion: "dual-v2",
    decode: { profileId: "raw-linear-srgb-v1", decoderVersion: "cpu-m1" },
    colorNodes: [
      {
        id: "color-1",
        kind: "BASIC_COLOR",
        version: 1,
        enabled: true,
        params: zeroColor(),
      },
    ],
    geometry: { targets: [], manualControlPoints: [] },
    localAdjustments: [],
    background: {
      mode: "KEEP",
      foregroundMaskId: null,
      backgroundBlobId: null,
    },
    detail: {
      denoise: 0,
      clarity: 0,
      superResolution: { enabled: false, scale: 2, modelId: null },
    },
    framing: {
      crop: { x: 0, y: 0, width: 1, height: 1 },
      rotateQuarterTurns: 0,
      flipX: false,
      flipY: false,
    },
    overlays: [],
    modelManifest: [],
  };
}
export const colorFields: {
  key: keyof ColorParams;
  label: string;
  min: number;
  max: number;
  step: number;
}[] = [
  { key: "exposureEv", label: "曝光", min: -5, max: 5, step: 0.05 },
  { key: "temperatureOffset", label: "色温偏移", min: -1, max: 1, step: 0.01 },
  { key: "tint", label: "色调", min: -1, max: 1, step: 0.01 },
  { key: "contrast", label: "对比度", min: -1, max: 1, step: 0.01 },
  { key: "highlights", label: "高光", min: -1, max: 1, step: 0.01 },
  { key: "shadows", label: "阴影", min: -1, max: 1, step: 0.01 },
  { key: "saturation", label: "饱和度", min: -1, max: 1, step: 0.01 },
];
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
export const recipeEqual = (a: Recipe, b: Recipe) =>
  canonical(a) === canonical(b);
export async function recipeHash(recipe: Recipe) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical(recipe)),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export function normalizeCrop(crop: Crop): Crop {
  const x = Math.max(0, Math.min(0.99, crop.x)),
    y = Math.max(0, Math.min(0.99, crop.y));
  return {
    x,
    y,
    width: Math.max(0.01, Math.min(1 - x, crop.width)),
    height: Math.max(0.01, Math.min(1 - y, crop.height)),
  };
}
export function geometryChanged(recipe: Recipe) {
  const f = recipe.framing;
  if (recipe.schemaVersion !== 2 || !f) return false;
  return (
    f.rotateQuarterTurns !== 0 ||
    f.flipX ||
    f.flipY ||
    f.crop.x !== 0 ||
    f.crop.y !== 0 ||
    f.crop.width !== 1 ||
    f.crop.height !== 1
  );
}
export interface PreviewIdentity {
  photoId: string;
  basisRevisionId: string;
  draftHash: string;
}
export function matchesPreview(
  identity: PreviewIdentity,
  ticket: PreviewTicket,
  job: Job,
): boolean {
  return (
    job.state === "SUCCEEDED" &&
    job.id === ticket.jobId &&
    job.photoId === identity.photoId &&
    job.revisionId === identity.basisRevisionId &&
    ticket.revisionId === identity.basisRevisionId &&
    ticket.draftHash === identity.draftHash &&
    job.request.draftHash === identity.draftHash &&
    job.request.basisRevisionId === identity.basisRevisionId &&
    job.request.renderKey === ticket.renderKey &&
    (job.request.previewQuality ?? "EXACT") === ticket.previewQuality
  );
}
