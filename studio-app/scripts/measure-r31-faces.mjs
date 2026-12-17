import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import {root} from './environment.mjs';
const require=createRequire(path.join(root,'frontend/package.json'));
const ts=require('typescript');
// Verification-only TS loader; product code is evaluated without rewriting its math.
require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {reviewFaces}=require(path.join(root,'frontend/src/domain/culling-faces.ts'));
const {faceRetouchLayer}=require(path.join(root,'frontend/src/domain/face-detection.ts'));
const input=JSON.parse(fs.readFileSync(path.join(root,'verification/r31-quality/landmarks.json'),'utf8'));
const output={scope:'Production reviewFaces and faceRetouchLayer evaluated on real CPU landmark outputs, not a second formula implementation.',inputSha256:createHash('sha256').update(JSON.stringify(input)).digest('hex'),samples:[]};
for(const sample of input.samples){
 const detection=sample.metrics.faceDetection;
 const reviews=reviewFaces(detection,detection);
 const layers=detection.faces.map(face=>{try{return {faceId:face.id,layer:faceRetouchLayer(face)}}catch(error){return {faceId:face.id,error:error.message}}});
 output.samples.push({file:sample.file,reviews,layers});
 console.log(sample.file,JSON.stringify(reviews.map(r=>({id:r.id,eyes:r.eyes.map(e=>[e.state,e.ratio]),expression:r.expression}))),JSON.stringify(layers.filter(x=>x.error)));
}
fs.writeFileSync(path.join(root,'verification/r31-quality/reviews.json'),JSON.stringify(output,null,2)+'\n');
