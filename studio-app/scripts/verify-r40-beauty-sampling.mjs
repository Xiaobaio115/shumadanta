import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const run=path.resolve(process.argv[2]??'');
assert.equal(path.dirname(run),path.join(root,'.run'));assert.ok(path.basename(run).startsWith('r40-'));
const require=createRequire(path.join(root,'frontend/package.json')),ts=require('typescript');
require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {representativeCheek,overlappingBeautyFaces}=require(path.join(root,'frontend/src/domain/beauty-sampling.ts'));
const {beautyParams,cheekSample}=require(path.join(root,'frontend/src/domain/beauty.ts'));
const {faceRetouchLayer}=require(path.join(root,'frontend/src/domain/face-detection.ts'));
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const input=path.join(run,'input.json'),data=JSON.parse(fs.readFileSync(input,'utf8'));
data.inputSha256=hash(input);
for(const s of data.samples){
 const proxy=path.join(root,s.proxy);assert.equal(hash(proxy),s.proxySha256);
 const raster={width:s.proxyWidth,height:s.proxyHeight,data:new Uint8ClampedArray(fs.readFileSync(proxy))};
 const overlaps=overlappingBeautyFaces(s.detection.faces);s.sampling=[];s.before={};s.after={};
 const layers=s.detection.faces.map((face,index)=>{
   const before=overlaps.has(face.id)?{sample:cheekSample(face),method:'geometry'}:representativeCheek(face,raster,s.width,s.height);
   const after=representativeCheek(face,raster,s.width,s.height);
   s.sampling.push({faceId:face.id,overlap:overlaps.has(face.id),before,after});
   return {...faceRetouchLayer(face),id:'retouch-r40-'+(index+1)};
 });
 for(const level of ['NATURAL','BALANCED','POLISHED']) for(const variant of ['before','after']){
   s[variant][level]=layers.map((layer,index)=>({...layer,params:beautyParams(s.detection.faces[index],level,s.sampling[index][variant].sample)}));
 }
 console.log(s.file,JSON.stringify(s.sampling));
}
const files=[...Object.keys(require.cache).filter(p=>p.startsWith(path.join(root,'frontend/src'))),fileURLToPath(import.meta.url)];
data.productHashes=Object.fromEntries(files.map(file=>[path.relative(root,file).replaceAll('\\','/'),hash(file)]));
fs.writeFileSync(path.join(run,'recipes.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
