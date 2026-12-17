import { LANDMARK_MODEL_SHA256, landmarkFaceMask } from "./face-landmarks";
import { protectedFaceMask } from "./face-protection";
import type { FaceCandidate, FaceDetection, LocalRetouch } from "../api/types";
import { defaultRetouch } from "./recipe";
export const FACE_MODEL_SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4";
export const FACE_LAYER_LIMIT = 8;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const range = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const integer = (v: unknown, max: number): v is number => range(v, 1, max) && Number.isInteger(v);
const expressionScores = ["eyeBlinkLeft", "eyeBlinkRight", "eyeWideLeft", "eyeWideRight", "mouthSmileLeft", "mouthSmileRight", "jawOpen"];
export function expressionValid(value: unknown): boolean {
  return object(value) && exact(value, ["version", "scores"]) && value.version === "mediapipe-expression-v1" && object(value.scores) && exact(value.scores, expressionScores) && expressionScores.every(key => range((value.scores as Record<string, unknown>)[key], 0, 1));
}
export function faceDetectionError(value: unknown, source: { sourceSha256: string; width: number; height: number }): string {
  const fine = object(value) && value.version === "mediapipe-landmarks-v1";
  const fields = ["version", "sourceSha256", "modelSha256", "width", "height", "detectorWidth", "detectorHeight", "truncated", "faces"];
  if (fine) fields.push("detectorModelSha256", "skippedFaces");
  if (!object(value) || !exact(value, fields) || (!fine && value.version !== "yunet-face-v1") || value.modelSha256 !== (fine ? LANDMARK_MODEL_SHA256 : FACE_MODEL_SHA256) || (fine && value.detectorModelSha256 !== FACE_MODEL_SHA256))
    return "人脸检测结果格式或模型版本无效，请重新检测。";
  if (typeof value.sourceSha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sourceSha256) || value.sourceSha256 !== source.sourceSha256)
    return "检测结果与当前原图不一致，请重新检测。";
  // Import dimensions are already EXIF-normalized; never swap them a second time.
  if (!integer(value.width, 2147483647) || !integer(value.height, 2147483647) || value.width !== source.width || value.height !== source.height || !integer(value.detectorWidth, Math.min(1280, value.width)) || !integer(value.detectorHeight, Math.min(1280, value.height)))
    return "检测结果的原图尺寸不一致，请重新检测。";
  const skipped = fine ? value.skippedFaces : 0;
  if (!range(skipped, 0, 20) || !Number.isInteger(skipped)) return "未完成精细定位的人脸数量无效。";
  if (typeof value.truncated !== "boolean" || !Array.isArray(value.faces) || value.faces.length + skipped > 20 || (value.truncated && value.faces.length + skipped !== 20))
    return "人脸候选数量无效，请重新检测。";
  let confidence = 1;
  for (const [index, face] of value.faces.entries()) {
    if (!object(face) || !exact(face, ["id", "x", "y", "width", "height", "confidence", "landmarks", ...(fine ? ["mesh", ...(Object.hasOwn(face, "expression") ? ["expression"] : [])] : [])]) || face.id !== "face-" + (index + 1) || !range(face.confidence, .85, confidence))
      return "人脸候选编号或置信度无效，请重新检测。";
    if (fine && Object.hasOwn(face, "expression") && !expressionValid(face.expression)) return "眼部与表情信号格式无效，请重新检查。";
    confidence = face.confidence;
    if (fine && (!Array.isArray(face.mesh) || face.mesh.length !== 478 || face.mesh.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(n => range(n, 0, 1)))))
      return "精细人脸点必须是478个有效原图坐标，请重新定位。";
    if (!range(face.x, 0, 1) || !range(face.y, 0, 1) || !range(face.width, Number.MIN_VALUE, 1) || !range(face.height, Number.MIN_VALUE, 1) || face.x + face.width > 1 || face.y + face.height > 1 || !Array.isArray(face.landmarks) || face.landmarks.length !== 5 || face.landmarks.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(n => range(n, 0, 1))))
      return "人脸候选坐标无效，请重新检测。";
  }
  return "";
}
export function faceSelectionError(detection: FaceDetection | null, ids: string[], layerCount: number): string {
  if (!detection || !ids.length) return "请选择需要创建选区的人脸。";
  if (new Set(ids).size !== ids.length || ids.some(id => !detection.faces.some(face => face.id === id))) return "人脸选择已失效，请重新选择。";
  if (layerCount + ids.length > FACE_LAYER_LIMIT) return "最多8个蒙版，当前剩余" + Math.max(0, FACE_LAYER_LIMIT - layerCount) + "层；请减少选择或删除已有蒙版。";
  return "";
}
export function faceRetouchLayer(face: FaceCandidate): LocalRetouch {
  return {
    id: "retouch-" + crypto.randomUUID(), kind: "LOCAL_RETOUCH", version: 1, enabled: true, params: defaultRetouch(),
    mask: face.mesh ? landmarkFaceMask(face) : protectedFaceMask(face),
  };
}
