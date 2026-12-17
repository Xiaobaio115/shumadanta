import type { FaceDetection } from "../src/api/types";

// Geometry-only replay: rotate persisted points into an expanded canvas, without
// running a model or resampling pixels. The source SHA is a fixture identifier.
export function rotateReviewGeometry(value: FaceDetection, degrees: number): FaceDetection {
  const result = structuredClone(value);
  const angle = degrees * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  const width = Math.ceil(Math.abs(value.width * c) + Math.abs(value.height * s)) + 4;
  const height = Math.ceil(Math.abs(value.width * s) + Math.abs(value.height * c)) + 4;
  const point = ([x, y]: [number, number]): [number, number] => {
    const u = x * value.width - value.width / 2, v = y * value.height - value.height / 2;
    return [(u * c - v * s + width / 2) / width, (u * s + v * c + height / 2) / height];
  };
  result.width = width; result.height = height;
  const scale = Math.min(1, 1280 / Math.max(width, height));
  result.detectorWidth = Math.max(1, Math.round(width * scale));
  result.detectorHeight = Math.max(1, Math.round(height * scale));
  for (const face of result.faces) {
    const corners = [[face.x, face.y], [face.x + face.width, face.y],
      [face.x, face.y + face.height], [face.x + face.width, face.y + face.height]] as [number, number][];
    const transformed = corners.map(point);
    face.x = Math.min(...transformed.map(p => p[0])); face.y = Math.min(...transformed.map(p => p[1]));
    face.width = Math.max(...transformed.map(p => p[0])) - face.x;
    face.height = Math.max(...transformed.map(p => p[1])) - face.y;
    face.mesh = face.mesh!.map(point); face.landmarks = face.landmarks.map(point);
  }
  return result;
}
