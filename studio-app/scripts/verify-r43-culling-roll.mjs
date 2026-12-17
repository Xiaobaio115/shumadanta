import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, '.run', 'r43-culling-roll-' + randomUUID());
fs.mkdirSync(out);
const rel = p => path.relative(root,p).replaceAll('\\','/');
const sha = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const require = createRequire(path.join(root,'frontend/package.json'));
const ts = require('typescript');
const compile = text => ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
require.extensions['.ts'] = (mod,file) => mod._compile(compile(fs.readFileSync(file,'utf8')),file);
const { reviewFaces } = require(path.join(root,'frontend/src/domain/culling-faces.ts'));
const { rotateReviewGeometry } = require(path.join(root,'frontend/tests/culling-roll.fixture.ts'));
const before = path.join(root,'.run/r43-culling-roll-work/before/frontend/src/domain/culling-faces.ts');
const old = new Module(path.join(root,'frontend/src/domain/__r43_old_pose.ts'));
old.filename=old.id; old.paths=Module._nodeModulePaths(path.dirname(old.id));
old._compile(compile(fs.readFileSync(before,'utf8')),old.id);
const sources = ['verification/r31-quality/landmarks.json','verification/r43-culling-signals/fixture.json'];
const inputs = [...sources,'frontend/src/domain/culling-faces.ts','frontend/src/domain/culling-expression.ts',
  'frontend/tests/culling-roll.fixture.ts','scripts/verify-r43-culling-roll.mjs',rel(before)];
const report={status:'running',startedAt:new Date().toISOString(),runDir:rel(out),
  scope:'Persisted real-model landmark geometry replay only; no pixel rotation, new inference or independent human accuracy evidence',
  limits:['Post-pilot development data; immutable eye labels unchanged','Rotation checks algorithm invariance, not model robustness under image rotation',
    'One closed eye on the Andy profile loses a strong hint and remains a quality miss','No lowering of closure coefficients, aperture or pose gates','Independent human receipts remain zero'],
  inputHashes:Object.fromEntries(inputs.map(p=>[p,sha(path.join(root,p))])),rows:[],changed:[],labelCounts:{},rotationChecks:0,oldRotationMismatches:0};
fs.copyFileSync(import.meta.filename,path.join(out,'runner.mjs'));
const normalize=(d,r)=>{
 const face=d.faces.find(f=>f.id===r.id), m=face.mesh;
 const x=ids=>(m[ids[0]][0]+m[ids[1]][0])/2;
 const keys=[{key:'modelRight',x:x([33,133])},{key:'modelLeft',x:x([362,263])}].sort((a,b)=>a.x-b.x);
 return {eyes:Object.fromEntries(keys.map((k,i)=>[k.key,{hint:r.expression.eyes[i].hint,ratio:r.eyes[i].ratio,state:r.eyes[i].state}])),
   mouthRatio:r.mouthRatio,mouth:r.expression.mouth,caution:r.caution};
};
const comparable=r=>({eyes:Object.fromEntries(Object.entries(r.eyes).map(([k,v])=>[k,{...v,ratio:v.ratio===null?null:Math.round(v.ratio*1e9)/1e9}]).sort()),
 mouthRatio:r.mouthRatio===null?null:Math.round(r.mouthRatio*1e9)/1e9,mouth:r.mouth,caution:r.caution});
try {
 for (const source of sources) {
  const input=JSON.parse(fs.readFileSync(path.join(root,source),'utf8'));
  for (const sample of input.samples) {
   const d=sample.metrics.faceDetection, untouched=JSON.stringify(d), current=reviewFaces(d,d), original=old.exports.reviewFaces(d,d);
   for (const r of current) {
    const a=normalize(d,original.find(f=>f.id===r.id)), b=normalize(d,r);
    const row={source,file:sample.file,faceId:r.id,before:a,after:b};report.rows.push(row);
    if(JSON.stringify(comparable(a))!==JSON.stringify(comparable(b)))report.changed.push(row);
   }
   for (let angle=-180;angle<=180;angle+=15) {
    const transformed=rotateReviewGeometry(d,angle), immutable=JSON.stringify(transformed);
    const actual=reviewFaces(transformed,transformed), prior=old.exports.reviewFaces(transformed,transformed);
    for(const r of current) {
     const expected=comparable(normalize(d,r));
     assert.deepEqual(comparable(normalize(transformed,actual.find(f=>f.id===r.id))),expected,source+' '+sample.file+' '+r.id+' '+angle);
     const oldExpected=comparable(normalize(d,original.find(f=>f.id===r.id)));
     if(JSON.stringify(comparable(normalize(transformed,prior.find(f=>f.id===r.id))))!==JSON.stringify(oldExpected))report.oldRotationMismatches++;
     report.rotationChecks++;
    }
    assert.equal(JSON.stringify(transformed),immutable);
   }
   assert.equal(JSON.stringify(d),untouched);
  }
  if(input.labels) {
   const counts={closed:0,strongClosedBefore:0,strongClosedAfter:0,open:0,falseClosedBefore:0,falseClosedAfter:0,unknown:0,closedOnUnknownBefore:0,closedOnUnknownAfter:0,misses:[]};
   for(const label of input.labels) {
    const d=input.samples.find(s=>s.file===label.file).metrics.faceDetection;
    const [x1,y1,x2,y2]=label.region;
    const faces=d.faces.filter(f=>f.x+f.width/2>=x1&&f.x+f.width/2<=x2&&f.y+f.height/2>=y1&&f.y+f.height/2<=y2);
    assert.equal(faces.length,1);
    const a=old.exports.reviewFaces(d,d).find(f=>f.id===faces[0].id), b=reviewFaces(d,d).find(f=>f.id===faces[0].id);
    label.eyes.forEach((truth,i)=>{
     const was=a.expression.eyes[i].hint==='CLOSED', is=b.expression.eyes[i].hint==='CLOSED';
     if(truth==='CLOSED'){counts.closed++;counts.strongClosedBefore+=+was;counts.strongClosedAfter+=+is;
      if(!is)counts.misses.push({file:label.file,eye:i,truth,before:a.expression.eyes[i].hint,after:b.expression.eyes[i].hint});}
     else if(truth==='OPEN'){counts.open++;counts.falseClosedBefore+=+was;counts.falseClosedAfter+=+is;}
     else {counts.unknown++;counts.closedOnUnknownBefore+=+was;counts.closedOnUnknownAfter+=+is;}
    });
   }
   report.labelCounts=counts;
   assert.equal(counts.closed,6);assert.equal(counts.strongClosedBefore,6);assert.equal(counts.strongClosedAfter,5);
   assert.equal(counts.open,10);assert.equal(counts.falseClosedAfter,0);assert.equal(counts.unknown,6);assert.equal(counts.closedOnUnknownAfter,0);
   report.eyeQualityAccepted=false;
  }
 }
 report.status='passed';report.inputsUnchanged=Object.entries(report.inputHashes).every(([p,h])=>sha(path.join(root,p))===h);
 assert(report.inputsUnchanged);
} catch(error){report.status='failed';report.error=error.stack;process.exitCode=1;}
finally {report.finishedAt=new Date().toISOString();fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({report:rel(path.join(out,'report.json')),status:report.status,faces:report.rows.length,rotationChecks:report.rotationChecks,oldRotationMismatches:report.oldRotationMismatches,changed:report.changed.map(r=>({file:r.file,faceId:r.faceId})),labelCounts:report.labelCounts,error:report.error},null,2));}
