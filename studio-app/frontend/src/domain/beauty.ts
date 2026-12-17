/** One-click natural beauty built from existing local capabilities.
 *
 *  It composes three things that already exist and are already verified:
 *  real 478-point face landmarks, the FACE_PROTECTION oval with eye/brow/lip
 *  holes, and the R10 skin-range gate. Nothing here is generative and nothing
 *  is uploaded; it is a tuned retouch preset plus an automatic cheek sample.
 */
import type { FaceCandidate, RetouchParams, SkinRange } from "../api/types";

export type BeautyLevel = "NATURAL" | "BALANCED" | "POLISHED";

export interface BeautyPreset {
  id: BeautyLevel;
  label: string;
  hint: string;
  amount: number;
  radius: number;
  detailProtection: number;
  tolerance: number;
  softness: number;
}

/** Detail protection stays high on purpose: cheeks smooth, eyes and brows keep
 *  their texture. The levels only move amount/radius a little. */
export const BEAUTY_PRESETS: BeautyPreset[] = [
  { id: "NATURAL", label: "自然", hint: "几乎看不出处理，保留皮肤质感", amount: .26, radius: .008, detailProtection: .86, tolerance: .07, softness: .6 },
  { id: "BALANCED", label: "标准", hint: "影楼常用的自然柔化", amount: .42, radius: .01, detailProtection: .7, tolerance: .09, softness: .5 },
  { id: "POLISHED", label: "精致", hint: "更明显的柔化，仍保护五官细节", amount: .58, radius: .012, detailProtection: .58, tolerance: .11, softness: .45 },
];

export const beautyPreset = (level: BeautyLevel): BeautyPreset =>
  BEAUTY_PRESETS.find(preset => preset.id === level) ?? BEAUTY_PRESETS[0]!;

/** MediaPipe mesh indices at the centre of each cheek. */
export const CHEEK_POINTS = [205, 425] as const;

/** Keep the sample on an actual cheek. Averaging left/right coordinates
 *  lands on the nose or philtrum instead of averaging their skin colors.
 *  Prefer the cheek with more horizontal clearance from the nose; this is
 *  a geometry heuristic, not skin/lighting classification. */
export function cheekSample(face: FaceCandidate): { x: number; y: number } {
  const left = face.x + face.width * .1, right = face.x + face.width * .9;
  const top = face.y + face.height * .1, bottom = face.y + face.height * .9;
  const nose = face.landmarks[2];
  const noseX = nose && Number.isFinite(nose[0]) && nose[0] >= left && nose[0] <= right
    ? nose[0] : face.x + face.width / 2;
  const points = face.mesh?.length === 478 ? CHEEK_POINTS.map(index => face.mesh![index]) : [];
  const valid = points.filter((point): point is [number, number] => !!point &&
    Number.isFinite(point[0]) && Number.isFinite(point[1]) &&
    point[0] >= left && point[0] <= right && point[1] >= top && point[1] <= bottom &&
    Math.abs(point[0] - noseX) >= face.width * .1);
  const best = valid.reduce<[number, number] | undefined>((selected, point) =>
    !selected || Math.abs(point[0] - noseX) > Math.abs(selected[0] - noseX) + 1e-8
      ? point : selected, undefined);
  if (best) return { x: best[0], y: best[1] };
  // No usable cheek mesh: stay lateral to the nose, away from the centreline.
  return {
    x: face.x + face.width * (noseX >= face.x + face.width / 2 ? .3 : .7),
    y: face.y + face.height * .58,
  };
}

export function beautySkinRange(face: FaceCandidate, level: BeautyLevel, sample = cheekSample(face)): SkinRange {
  const preset = beautyPreset(level);
  return { version: 1, enabled: true, sampleX: sample.x, sampleY: sample.y, tolerance: preset.tolerance, softness: preset.softness };
}

/** Full retouch params for one face at one level, including the skin gate. */
export function beautyParams(face: FaceCandidate, level: BeautyLevel, sample = cheekSample(face)): RetouchParams {
  const preset = beautyPreset(level);
  return {
    amount: preset.amount,
    radius: preset.radius,
    detailProtection: preset.detailProtection,
    skinRange: beautySkinRange(face, level, sample),
    sharedProtection: { version: 1, enabled: true },
  };
}

/** Human readable summary used by the UI after a run. */
export const beautySummary = (level: BeautyLevel, faces: number) =>
  "已按「" + beautyPreset(level).label + "」为 " + faces + " 张人脸创建柔肤选区：只柔化取样到的肤色区域，保留眼睛、眉毛和嘴唇的保护选区。";
