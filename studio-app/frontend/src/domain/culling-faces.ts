import type { FaceCandidate, FaceDetection } from "../api/types";
import { bilateralNarrowingSupported, blinkLabels, reviewBlinkPair, mouthHint, type BlinkHint } from "./culling-expression";
import { faceDetectionError } from "./face-detection";

export type EyeState = "SMALL" | "BORDERLINE" | "OPENING" | "UNKNOWN";
export interface FaceReview {
  id: string;
  crop: [number, number, number, number];
  eyes: { side: "左" | "右"; center: { x: number; y: number }; ratio: number | null; state: EyeState; profileRisk: boolean }[];
  mouthRatio: number | null;
  caution: string;
  expression: { available: boolean; eyes: { side: "左" | "右"; blink: number | null; hint: BlinkHint }[]; mouth: string; scores: FaceCandidate["expression"] };
}
export const eyeLabels: Record<EyeState, string> = {
  SMALL: "开合较小，请复核",
  BORDERLINE: "开合临界，请复核",
  OPENING: "测得眼睑间距，睁闭需看原图",
  UNKNOWN: "无法可靠判断",
};
// The profile cue explains an existing abstention. It cannot replace a blink cue.
export function eyeReviewText(eye: FaceReview["eyes"][number], hint: BlinkHint): string {
  if (eye.profileRisk && hint === "UNCERTAIN")
    return `侧脸可能遮挡这只眼，${blinkLabels[hint]}`;
  if (eye.profileRisk && hint === "UNAVAILABLE")
    return "侧脸可能遮挡这只眼，无法判断";
  return hint === "UNAVAILABLE" ? eyeLabels[eye.state] : blinkLabels[hint];
}
// Geometric review bands, not a calibrated blink / emotion classifier.
// All distances use EXIF-normalized source pixels, not anisotropic UV units.
export function reviewFaces(
  value: FaceDetection,
  source: { sourceSha256: string; width: number; height: number },
): FaceReview[] {
  const invalid = faceDetectionError(value, source);
  if (invalid) throw new Error(invalid);
  if (value.version !== "mediapipe-landmarks-v1")
    throw new Error("需要精细人脸定位后才能检查眼部。");
  return value.faces.map((face) => measure(face, source.width, source.height));
}
function measure(
  face: FaceCandidate,
  width: number,
  height: number,
): FaceReview {
  const points = face.mesh!.map(([x, y]) => [x * width, y * height] as const);
  const distance = (a: number, b: number) =>
    Math.hypot(points[a]![0] - points[b]![0], points[a]![1] - points[b]![1]);
  const definitions = [
    [33, 133, 160, 144, 158, 153],
    [362, 263, 385, 380, 387, 373],
  ];
  const measured = definitions
    .map((ids, index) => ({
      modelSide: index === 0 ? "eyeBlinkRight" as const : "eyeBlinkLeft" as const,
      wideSide: index === 0 ? "eyeWideRight" as const : "eyeWideLeft" as const,
      x: (points[ids[0]!]![0] + points[ids[1]!]![0]) / 2,
      y: (points[ids[0]!]![1] + points[ids[1]!]![1]) / 2,
      width: distance(ids[0]!, ids[1]!),
      opening: (distance(ids[2]!, ids[3]!) + distance(ids[4]!, ids[5]!)) / 2,
    }))
    .sort((a, b) => a.x - b.x);
  const min = Math.min(...measured.map((e) => e.width)),
    max = Math.max(...measured.map((e) => e.width));
  const clipped =
    face.x <= 0.002 ||
    face.y <= 0.002 ||
    face.x + face.width >= 0.998 ||
    face.y + face.height >= 0.998;
  // Pose is relative to the line joining the eye centres, in source pixels.
  // An image-horizontal gap changes under head roll and can hide strong cues
  // or make a profile look frontal. Projection keeps the same pose gates under
  // rotation; sorting only controls the screen-left / screen-right labels.
  const dx = measured[1]!.x - measured[0]!.x,
    dy = measured[1]!.y - measured[0]!.y,
    gap = Math.hypot(dx, dy);
  const nosePosition = gap > 0
    ? ((points[1]![0] - measured[0]!.x) * dx +
        (points[1]![1] - measured[0]!.y) * dy) / (gap * gap)
    : -1;
  const insufficientGeometry = min < 12 || clipped || gap < 12;
  // Only name a side if two geometric cues agree: the nose
  // projects past its centre AND that eye is at least a third narrower.
  // Tiny, clipped or overlapping estimates cannot support this explanation.
  // This describes pose risk, never observed visibility or lens reflection.
  const profileSide = nosePosition < 0 ? 0 : nosePosition > 1 ? 1 : null;
  const profileRiskIndex = !insufficientGeometry && gap > max && profileSide !== null &&
    measured[profileSide]!.width * 3 <= measured[1 - profileSide]!.width * 2
    ? profileSide : null;
  const geometryUnreliable =
    insufficientGeometry ||
    max > min * 2 ||
    nosePosition <= 0 ||
    nosePosition >= 1;
  const unreliable = geometryUnreliable || nosePosition < 0.1 || nosePosition > 0.9;
  const signals = measured.map((eye) => ({
    blink: face.expression?.scores[eye.modelSide] ?? null,
    wide: face.expression?.scores[eye.wideSide] ?? null,
    ratio: eye.width > 0 ? eye.opening / eye.width : null,
  }));
  // Relax only the inner nose-position margin, only for bilateral narrowing.
  // Clipping, small/degenerate eyes and severe profile still reject all cues.
  // Mouth measurements retain the original stricter pose gate.
  const narrowingSupported = !geometryUnreliable && bilateralNarrowingSupported(signals);
  const eyes = measured.map((eye, index) => {
    const ratio = eye.width > 0 ? eye.opening / eye.width : NaN;
    const valid =
      (!unreliable || narrowingSupported) && Number.isFinite(ratio) && ratio >= 0 && ratio <= 1;
    const state: EyeState = !valid
      ? "UNKNOWN"
      : ratio <= 0.16
        ? "SMALL"
        : ratio < 0.22
          ? "BORDERLINE"
          : "OPENING";
    return {
      side: index === 0 ? ("左" as const) : ("右" as const),
      center: { x: eye.x / width, y: eye.y / height },
      profileRisk: index === profileRiskIndex,
      ratio: valid ? ratio : null,
      state,
    };
  });
  const hints = reviewBlinkPair(signals.map((signal, index) => ({
    ...signal, ratio: eyes[index]!.ratio,
  })));
  const mouthWidth = distance(61, 291),
    mouth = distance(13, 14) / mouthWidth;
  const padX = face.width * 0.18,
    padY = face.height * 0.18;
  const x = Math.max(0, face.x - padX),
    y = Math.max(0, face.y - padY);
  return {
    id: face.id,
    crop: [
      x * width,
      y * height,
      (Math.min(1, face.x + face.width + padX) - x) * width,
      (Math.min(1, face.y + face.height + padY) - y) * height,
    ],
    eyes,
    expression: {
      available: !!face.expression,
      eyes: eyes.map((eye, index) => {
        const blink = face.expression?.scores[measured[index]!.modelSide] ?? null;
        return { side: eye.side, blink, hint: hints[index]! };
      }),
      mouth: mouthHint(face.expression, !unreliable),
      scores: face.expression,
    },
    mouthRatio:
      !unreliable &&
      mouthWidth >= 16 &&
      Number.isFinite(mouth) &&
      mouth >= 0 &&
      mouth <= 1
        ? mouth
        : null,
    caution: unreliable
      ? narrowingSupported
        ? "偏侧姿态下显示双眼开合偏小线索；不能据此确认闭眼，嘴部测量仍不可靠，请看原图复核。"
        : profileRiskIndex !== null
          ? "侧脸时双眼测量均不可靠，请放大原图分别查看眼睑。"
          : "小脸、边缘裁切或姿态使测量不可靠，请放大人工查看。"
      : "反光或遮挡可能影响判断，未提示闭眼也不能确认睁眼。请放大原图查看眼睑。",
  };
}
