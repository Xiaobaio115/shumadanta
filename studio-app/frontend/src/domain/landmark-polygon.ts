import type { FaceCandidate, PolygonMask } from "../api/types";
import { maskError } from "./mask-validation";
type Point = [number, number];
const cross = (a: Point, b: Point, c: Point) => (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
function intersects(a: Point, b: Point, c: Point, d: Point) {
  const ab = [cross(a,b,c),cross(a,b,d)], cd = [cross(c,d,a),cross(c,d,b)];
  return ab[0]! * ab[1]! <= 0 && cd[0]! * cd[1]! <= 0 &&
    Math.max(Math.min(a[0],b[0]),Math.min(c[0],d[0])) <= Math.min(Math.max(a[0],b[0]),Math.max(c[0],d[0])) &&
    Math.max(Math.min(a[1],b[1]),Math.min(c[1],d[1])) <= Math.min(Math.max(a[1],b[1]),Math.max(c[1],d[1]));
}
/** Landmark outlines are starting geometry, not semantic pixel masks. Never
 * repair collapsed or crossed outlines with a guessed bounding rectangle. */
export function landmarkPolygon(face: FaceCandidate, indices: readonly number[], feature: string): PolygonMask {
  const mesh = face.mesh;
  if (!mesh || mesh.length !== 478 || mesh.some(p => p.length !== 2 || p.some(n => !Number.isFinite(n) || n < 0 || n > 1)))
    throw new Error(`${feature}定位点无效，请重新定位或手动绘制。`);
  return validatedLandmarkPolygon(indices.map(i => [...mesh[i]!] as Point), feature);
}
export function validatedLandmarkPolygon(input: readonly Point[], feature: string): PolygonMask {
  const points: Point[] = input.map(p => [...p] as Point);
  // No outward blur into adjacent skin/eyes/teeth; rendering already
  // supersamples polygon boundaries. Users can refine the visible outline.
  const mask: PolygonMask = { kind: "POLYGON", version: 1, inverted: false, feather: 0, points };
  if (maskError(mask)) throw new Error(`${feature}过小或轮廓退化，请放大检查并改用手动选区。`);
  for (let i=0; i<points.length; i++) {
    const a=points[i]!, b=points[(i+1)%points.length]!;
    if (Math.hypot(a[0]-b[0],a[1]-b[1]) < 1e-8) throw new Error(`${feature}轮廓重合，请改用手动选区。`);
    for (let j=i+2; j<points.length; j++) {
      if (i===0 && j===points.length-1) continue;
      if (intersects(a,b,points[j]!,points[(j+1)%points.length]!)) throw new Error(`${feature}轮廓交叉，请改用手动选区。`);
    }
  }
  return mask;
}

/** Conservative geometry guard: touching either protected contour also rejects. */
export function polygonsOverlap(a: PolygonMask, b: PolygonMask): boolean {
  const inside = (p: Point, points: Point[]) => {
    let hit = false;
    for (let i=0,j=points.length-1;i<points.length;j=i++) {
      const u=points[i]!,v=points[j]!;
      if ((u[1]>p[1])!==(v[1]>p[1]) && p[0]<(v[0]-u[0])*(p[1]-u[1])/(v[1]-u[1])+u[0]) hit=!hit;
    }
    return hit;
  };
  for (let i=0;i<a.points.length;i++) for (let j=0;j<b.points.length;j++)
    if (intersects(a.points[i]!,a.points[(i+1)%a.points.length]!,b.points[j]!,b.points[(j+1)%b.points.length]!)) return true;
  return inside(a.points[0]!,b.points) || inside(b.points[0]!,a.points);
}
