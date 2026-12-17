import { describe, it, expect } from "vitest";
import { blinkHint, mouthHint } from "../src/domain/culling-expression";
import { expressionValid, faceDetectionError } from "../src/domain/face-detection";
import { reviewFaces } from "../src/domain/culling-faces";
import { faceReviewDetection, faceReviewItem } from "./culling-faces.fixture";
import type { FaceExpression } from "../src/api/types";
const source = faceReviewItem().analysis!;
const expression = (): FaceExpression => ({version:"mediapipe-expression-v1",scores:{eyeBlinkLeft:.9,eyeBlinkRight:.1,eyeWideLeft:0,eyeWideRight:0,mouthSmileLeft:.8,mouthSmileRight:.7,jawOpen:.5}});
describe("model-assisted review, never an automatic culling decision",()=>{
  it.each([[.8,.1,"CLOSED"],[.55,.22,"CLOSED"],[.1,.3,"OPEN"],[.8,.3,"UNCERTAIN"],[.1,.1,"UNCERTAIN"],[.5,.19,"UNCERTAIN"],[.9,null,"UNCERTAIN"],[null,.3,"UNAVAILABLE"]])("handles agreement and ambiguity %s %s",(score,ratio,want)=>expect(blinkHint(score as number|null,ratio as number|null)).toBe(want));
  it("retains old detection and identifies absent model data",()=>{const v=faceReviewDetection();expect(faceDetectionError(v,source)).toBe("");expect(reviewFaces(v,source)[0]!.expression.available).toBe(false);});
  it("maps model right to screen left and preserves identity across roll",()=>{const v=faceReviewDetection(.1);v.faces[0]!.expression=expression();const before=structuredClone(v);const r=reviewFaces(v,source)[0]!;expect(r.expression.eyes.map(x=>x.blink)).toEqual([.1,.9]);expect(r.expression.eyes[1]!.hint).toBe("CLOSED");expect(r.expression.mouth).toContain("嘴角上扬");expect(v).toEqual(before);});
  it("withholds decisive cues on clipped faces even with strong scores",()=>{const v=faceReviewDetection(.1);v.faces[0]!.x=0;v.faces[0]!.expression=expression();const r=reviewFaces(v,source)[0]!;expect(r.expression.eyes.every(e=>e.hint==="UNCERTAIN")).toBe(true);expect(r.expression.mouth).toContain("不可靠");});
  it.each([null,{}, {version:"v2",scores:{}}, {version:"mediapipe-expression-v1",scores:{}}])("rejects malformed extensions %s",bad=>expect(expressionValid(bad)).toBe(false));
  it.each([NaN,Infinity,-.1,1.1,true,"0.5"])("rejects invalid score %s",bad=>{const v=expression();(v.scores as any).jawOpen=bad;expect(expressionValid(v)).toBe(false);});
  it("rejects extras and only allows extension on fine mesh",()=>{const v=faceReviewDetection();v.faces[0]!.expression=expression();expect(faceDetectionError(v,source)).toBe("");(v.faces[0]!.expression as any).extra=0;expect(faceDetectionError(v,source)).not.toBe("");});
  it("describes mouth geometry without emotion attribution",()=>{expect(mouthHint(expression(),true)).toContain("张开");expect(mouthHint(undefined,true)).toContain("未提供");expect(mouthHint(expression(),false)).toContain("不可靠");});
});
