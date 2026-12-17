import type { LocalAdjustment, LocalRetouch, FaceCandidate, ProtectedFeature, ProtectedRadialMask } from "../api/types";
export const featureLabels = { "eye-1": "左侧眼眉", "eye-2": "右侧眼眉", mouth: "嘴唇" } as const;
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
export function protectedFaceMask(face: FaceCandidate): ProtectedRadialMask {
  if (face.width < .01 || face.height < .01 || face.landmarks.length !== 5)
    throw new Error("人脸过小，无法创建可靠的保护范围；请手动绘制柔肤选区。");
  const points = face.landmarks.map(([x, y]) => [(x - face.x) / face.width, (y - face.y) / face.height] as const);
  if (points.some(p => p.some(v => !Number.isFinite(v) || v < 0 || v > 1)))
    throw new Error("五官点超出人脸范围，请手动绘制柔肤选区。");
  const eyes = [points[0]!, points[1]!].sort((a, b) => a[0] - b[0]);
  const dx = eyes[1]![0] - eyes[0]![0], dy = eyes[1]![1] - eyes[0]![1], distance = Math.hypot(dx, dy);
  const mouth = [points[3]!, points[4]!].sort((a, b) => a[0] - b[0]);
  const mx = mouth[1]![0] - mouth[0]![0], my = mouth[1]![1] - mouth[0]![1], mouthWidth = Math.hypot(mx, my);
  if (distance < .08 || distance > .9 || mouthWidth < .03 || mouthWidth > .9)
    throw new Error("五官点距离异常，无法可靠保护；请手动绘制柔肤选区。");
  const eyeAngle = Math.atan2(dy, dx) * 180 / Math.PI;
  const features: ProtectedFeature[] = eyes.map((p, i) => ({
    id: i === 0 ? "eye-1" : "eye-2",
    // Shift toward the brow along the eye-line normal; measured in face-box coordinates.
    x: clamp(p[0] + dy * .10, 0, 1), y: clamp(p[1] - dx * .10, 0, 1),
    rx: clamp(distance * .38, .01, 1), ry: clamp(distance * .25, .01, 1), angle: eyeAngle, enabled: true,
  }));
  features.push({ id: "mouth", x: (mouth[0]![0] + mouth[1]![0]) / 2, y: (mouth[0]![1] + mouth[1]![1]) / 2,
    rx: clamp(Math.max(mouthWidth * .80, distance * .35), .01, 1), ry: clamp(distance * .23, .01, 1),
    angle: Math.atan2(my, mx) * 180 / Math.PI, enabled: true });
  return { kind: "PROTECTED_RADIAL", version: 1, x1: face.x, y1: face.y, x2: face.x + face.width,
    y2: face.y + face.height, feather: .5, inverted: false, protection: 1, features };
}

// A layer can supply its own feature holes without opting into receiving others'.
export function suppliesFaceProtection(layer: LocalAdjustment): layer is LocalRetouch {
  return layer.kind === "LOCAL_RETOUCH" && layer.enabled && layer.params.amount > 0 &&
    layer.mask.kind === "PROTECTED_RADIAL" && !layer.mask.inverted && layer.mask.protection > 0 &&
    layer.mask.features.some(feature => feature.enabled);
}
