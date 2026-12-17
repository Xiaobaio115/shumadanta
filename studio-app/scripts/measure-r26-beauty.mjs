import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {root} from './environment.mjs';
const require=createRequire(path.join(root,'frontend/package.json')),ts=require('typescript');
require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {representativeCheek,overlappingBeautyFaces}=require(path.join(root,'frontend/src/domain/beauty-sampling.ts'));
const {beautyParams,cheekSample}=require(path.join(root,'frontend/src/domain/beauty.ts'));
const {faceRetouchLayer}=require(path.join(root,'frontend/src/domain/face-detection.ts'));
const input=path.join(root,'.run/r26-beauty/input.json'),r=JSON.parse(fs.readFileSync(input,'utf8'));
r.inputSha256=createHash('sha256').update(fs.readFileSync(input)).digest('hex');
for(const s of r.samples){
 const raster={width:s.proxyWidth,height:s.proxyHeight,data:new Uint8ClampedArray(fs.readFileSync(s.proxy))};
 const overlaps=overlappingBeautyFaces(s.detection.faces);
 s.layers=s.detection.faces.map(face=>{
  const selected=overlaps.has(face.id)?{sample:cheekSample(face),method:"geometry",reason:"overlapping-face-bounds"}:representativeCheek(face,raster,s.width,s.height), layer=faceRetouchLayer(face);
  console.log(s.file,face.id,JSON.stringify({old:cheekSample(face),...selected}));
  return{...layer,params:beautyParams(face,'NATURAL',selected.sample),oldParams:beautyParams(face,'NATURAL'),selected,
   levels:Object.fromEntries(['NATURAL','BALANCED','POLISHED'].map(level=>[level,beautyParams(face,level,selected.sample)]))};
 });
}
const output=path.join(root,'verification/r26-beauty/recipes.json');
if(process.argv.includes('--verify')) {
 const stored=JSON.parse(fs.readFileSync(output,'utf8'));
 assert.equal(stored.inputSha256,r.inputSha256);assert.equal(stored.landmarksSha256,r.landmarksSha256);
 const effective=x=>x.samples.map(s=>({...s,layers:s.layers.map(({id,label,...layer})=>layer)}));
 assert.deepEqual(effective(stored),effective(r));
 const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
 const files=[...Object.keys(require.cache).filter(p=>p.startsWith(path.join(root,'frontend/src'))),path.join(root,'scripts/measure-r26-beauty.mjs')];
 const report={status:'passed',scope:'Replay actual product TS against saved real-image proxies; compare all persisted mask/parameter fields excluding generated layer identifiers.',recipeSha256:hash(output),inputSha256:hash(input),sourceHashes:Object.fromEntries(files.map(p=>[path.relative(root,p).replaceAll('\\','/'),hash(p)])),proxyHashes:Object.fromEntries(r.samples.map(s=>[path.relative(root,s.proxy).replaceAll('\\','/'),hash(s.proxy)])),samples:r.samples.length,faces:r.samples.reduce((sum,s)=>sum+s.layers.length,0)};
 fs.writeFileSync(path.join(root,'verification/r26-beauty/recipe-replay.json'),JSON.stringify(report,null,2)+'\n');
 console.log('Verified actual product recipes without modifying captured evidence.');
} else fs.writeFileSync(output,JSON.stringify(r,null,2)+'\n');
