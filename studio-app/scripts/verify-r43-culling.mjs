import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { frozenLabels, labelsSha256 } from './verify-r43-culling-labels.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = file => sha(fs.readFileSync(file));
const args = process.argv.slice(2);
assert(args.every((a,i) => a === '--infer' || a === '--tests' || a === '--out' || args[i-1] === '--out'), 'Unknown argument');
const requested = args.includes('--out') ? args[args.indexOf('--out')+1] : undefined;
if (args.includes('--out')) assert(requested && !requested.startsWith('--'), '--out needs a directory');
const out = path.resolve(root, requested || '.run/r43-culling-' + randomUUID());
assert.equal(path.dirname(out), path.join(root, '.run'), 'Output must be a direct child of .run');
assert.match(path.basename(out), /^r43-culling-[a-zA-Z0-9-]+$/);
fs.mkdirSync(path.join(root, '.run'), {recursive:true});
assert.equal(fs.realpathSync(path.dirname(out)), fs.realpathSync(path.join(root,'.run')));
fs.mkdirSync(out, {recursive:true});
assert(!fs.lstatSync(out).isSymbolicLink(), 'No redirected run directory');
assert(!fs.existsSync(path.join(out,'result.json')), 'Never overwrite an existing result; use a new run ID');
const write = (name,value) => fs.writeFileSync(path.join(out,name), JSON.stringify(value,null,2)+'\n', {flag:'wx'});
const labelsText = JSON.stringify(frozenLabels,null,2)+'\n';
assert.equal(sha(labelsText), labelsSha256);
const labelsPath = path.join(out,'labels.frozen.json');
if (fs.existsSync(labelsPath)) assert.equal(hash(labelsPath), labelsSha256);
else fs.writeFileSync(labelsPath, labelsText, {flag:'wx'});
for (const source of frozenLabels.sources) {
  assert.equal(source.localPath, 'verification/r25-samples/'+source.file);
  assert.equal(hash(path.join(root,source.localPath)),source.sha256,source.file+' source mismatch');
}
const historical = {
  'verification/r31-quality/landmarks.json':'117efa7f246c1296b7a27e7eb5fda547a41492ac8fd6ac567ae13dfb9f9e9f68',
  'verification/r31-quality/reviews.json':'f7e12692b42c347970da1a4ebe779084957063e455b98ef929476b2f50704d51',
};
for (const [p,h] of Object.entries(historical)) assert.equal(hash(path.join(root,p)),h,p);
const scopedFiles = [
  'frontend/src/domain/culling-faces.ts','frontend/src/domain/culling-expression.ts',
  'frontend/tests/r43-culling-review.test.ts','frontend/src/components/CullingFaceReview.vue',
  'scripts/verify-r43-culling.mjs','scripts/verify-r43-culling-labels.mjs',
  'worker/studio_worker/landmarks.py','worker/studio_worker/expression.py','worker/studio_worker/face.py',
  'worker/models/face_landmarker.task','worker/models/face_detection_yunet_2023mar.onnx',
];
const runtimeHashes = Object.fromEntries(scopedFiles.map(p=>[p,hash(path.join(root,p))]));
const report = {startedAt:new Date().toISOString(), status:'running', out:path.relative(root,out).replaceAll('\\','/'), labelsSha256, runtimeHashes,
  scope:'Finite development set, not independent accuracy. Existing licensed JPEGs only; no services, network, data, JAR, dist or historical writes.',
  labelCounts:frozenLabels.labelRecords.flatMap(r=>r.eyes).reduce((a,k)=>(a[k]=(a[k]||0)+1,a),{}),
  checks:[], limitations:['Single Codex visual annotator; independent human adjudication not performed.', 'Thresholds developed on this set; no independent holdout / population calibration.', 'No per-eye visibility signal. OPEN_SIGNAL does not confirm open eyes or detect glasses.', 'Severe-profile and undetected closed eyes remain misses. No automatic decisions.']};
const env = {...process.env, TMP:out, TEMP:out, TMPDIR:out, PYTHONDONTWRITEBYTECODE:'1',
  MPLCONFIGDIR:path.join(out,'matplotlib-cache'), MPLBACKEND:'Agg', OMP_NUM_THREADS:'1', OPENBLAS_NUM_THREADS:'1',
  STUDIO_DATA_DIR:path.join(out,'worker-data')};
function run(command, commandArgs, name, timeout=180000) {
  const result=spawnSync(command,commandArgs,{cwd:root,env,windowsHide:true,encoding:'utf8',timeout,maxBuffer:16*1024*1024});
  fs.writeFileSync(path.join(out,name+'.log'),(result.stdout||'')+(result.stderr||''),{flag:'wx'});
  report.checks.push({name,command,arguments:commandArgs,exitCode:result.status,error:result.error?.message});
  if (result.error) throw result.error;
  assert.equal(result.status,0,name+' failed; see '+path.join(out,name+'.log'));
}
const require = createRequire(path.join(root,'frontend/package.json'));
const ts = require('typescript');
require.extensions['.ts'] = (mod,file) => mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const { reviewFaces } = require(path.join(root,'frontend/src/domain/culling-faces.ts'));
const old = JSON.parse(fs.readFileSync(path.join(root,'verification/r31-quality/reviews.json'),'utf8'));
const cached = JSON.parse(fs.readFileSync(path.join(root,'verification/r31-quality/landmarks.json'),'utf8'));
function evaluate(input, origin) {
  const rows = frozenLabels.labelRecords.map(label=>{
    const sample=input.samples.find(s=>s.file===label.file);
    assert(sample, 'Missing sample '+label.file);
    assert.equal(sample.sourceSha256,frozenLabels.sources.find(s=>s.file===label.file).sha256);
    const detection=sample.metrics.faceDetection;
    const untouched=JSON.stringify(detection);
    const reviews=reviewFaces(detection,detection);
    assert.equal(JSON.stringify(detection),untouched,'Product mutated inference');
    const face=reviews.find(f=>f.id===label.faceId);
    const before=old.samples.find(s=>s.file===label.file).reviews.find(f=>f.id===label.faceId);
    return {...label,before:before?.expression.eyes.map(e=>e.hint)||['UNDETECTED','UNDETECTED'],
      after:face?.expression.eyes.map(e=>e.hint)||['UNDETECTED','UNDETECTED'],
      measured:face||null};
  });
  const eyeRows=rows.flatMap(row=>row.eyes.map((truth,i)=>({file:row.file,faceId:row.faceId,eye:i,truth,before:row.before[i],after:row.after[i]})));
  const confusion={};
  for (const row of eyeRows) {confusion[row.truth]??={};confusion[row.truth][row.after]=(confusion[row.truth][row.after]||0)+1;}
  const closed=eyeRows.filter(r=>r.truth==='CLOSED');
  const opened=eyeRows.filter(r=>r.truth==='OPEN');
  const unknown=eyeRows.filter(r=>r.truth==='UNKNOWN');
  const counts={closedTotal:closed.length,closedBefore:closed.filter(r=>r.before==='CLOSED').length,closedAfter:closed.filter(r=>r.after==='CLOSED').length,narrowReviewOnClosed:closed.filter(r=>r.after==='NARROW_SIGNAL').length,
    closedMisses:closed.filter(r=>r.after!=='CLOSED'),openTotal:opened.length,falseClosedOnOpen:opened.filter(r=>r.after==='CLOSED').length,
    unknownTotal:unknown.length,assertedOpenOnUnknownBefore:unknown.filter(r=>r.before==='OPEN').length,
    assertedOpenOnUnknownAfter:unknown.filter(r=>r.after==='OPEN').length,
    openSignalOnUnknown:unknown.filter(r=>r.after==='OPEN_SIGNAL').length,
    closedOnUnknown:unknown.filter(r=>r.after==='CLOSED').length};
  // Weak bilateral cues remain review prompts, never counted as detected closed eyes.
  assert.equal(counts.closedTotal,6); assert.equal(counts.closedBefore,0); assert.equal(counts.closedAfter,1); assert.equal(counts.narrowReviewOnClosed,3);
  assert.equal(counts.falseClosedOnOpen,0); assert.equal(counts.assertedOpenOnUnknownAfter,0);
  assert.equal(counts.openSignalOnUnknown,2); assert.equal(counts.closedOnUnknown,0);
  return {origin,counts,confusion,rows};
}
try {
  report.cached=evaluate(cached,'R31 hashed cached real CPU inference; no new model execution');
  if (args.includes('--infer')) {
    const py=String.raw`
from pathlib import Path
import json,sys,hashlib,shutil,uuid,time,socket,os,importlib.metadata
root=Path(sys.argv[1]);out=Path(sys.argv[2]);sys.path.insert(0,str(root/'worker'))
# Every transient is confined to this unique run, including module caches.
os.environ['MPLCONFIGDIR']=str(out/'matplotlib-cache')
from studio_worker.rendering import execute_task
from studio_worker.config import Limits
labels=json.loads((out/'labels.frozen.json').read_text(encoding='utf-8'))
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def blocked(*args,**kwargs):raise RuntimeError('Network disabled for R43 inference')
socket.create_connection=blocked;socket.socket.connect=blocked;socket.socket.connect_ex=blocked
store=out/'worker-data';(store/'originals').mkdir(parents=True,exist_ok=True)
report={'scope':'Fresh offline CPU production execute_task; explicit eight-file allowlist, no service or data writes','samples':[],
 'versions':{name:importlib.metadata.version(name) for name in ['mediapipe','numpy','Pillow','opencv-python-headless']}}
for entry in labels['sources']:
 source=root/entry['localPath'];assert digest(source)==entry['sha256']
 dest=store/'originals'/entry['file'];shutil.copyfile(source,dest)
 job,attempt,photo=[str(uuid.uuid4()) for _ in range(3)]
 task={'job':{'id':job,'type':'ANALYZE','photoId':photo,'revisionId':None,'request':{'analysisVersion':'mediapipe-landmarks-v1'}},
  'input':{'storageKey':'originals/'+dest.name,'size':dest.stat().st_size,'sha256':entry['sha256'],'mime':'image/jpeg','displayName':dest.name},
  'outputPrefix':f'tmp/{job}/{attempt}/','attemptId':attempt,'leaseToken':str(uuid.uuid4())}
 started=time.monotonic();result=execute_task(task,store,Limits());assert digest(source)==entry['sha256']
 report['samples'].append({'file':entry['file'],'sourceSha256':entry['sha256'],'seconds':time.monotonic()-started,'metrics':result['metrics']})
 print(entry['file'],len(result['metrics']['faceDetection']['faces']),flush=True)
(out/'fresh-landmarks.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
`;
    fs.writeFileSync(path.join(out,'infer.py'),py,{flag:'wx'});
    run(path.join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python'),['-B',path.join(out,'infer.py'),root,out],'fresh-inference');
    const fresh=JSON.parse(fs.readFileSync(path.join(out,'fresh-landmarks.json'),'utf8'));
    report.fresh=evaluate(fresh,'Fresh offline production CPU inference');
    report.inferenceReproduced=fresh.samples.every(s=>JSON.stringify(s.metrics.faceDetection)===JSON.stringify(cached.samples.find(c=>c.file===s.file).metrics.faceDetection));
    report.freshInferenceSha256=hash(path.join(out,'fresh-landmarks.json'));
  }
  if (args.includes('--tests')) {
    const config={root:path.join(root,'frontend'),cacheDir:path.join(out,'vite-cache'),test:{include:['tests/culling*.test.ts','tests/r43-culling*.test.ts'],environment:'node',clearMocks:true,watch:false,maxWorkers:1,
      reporters:['default','json'],outputFile:{json:path.join(out,'vitest.json')}}};
    fs.writeFileSync(path.join(out,'vitest.config.mjs'),'export default '+JSON.stringify(config)+';\n',{flag:'wx'});
    run(process.execPath,[path.join(root,'frontend/node_modules/vitest/vitest.mjs'),'run','--config',path.join(out,'vitest.config.mjs'),'--configLoader','native'],'vitest');
    const tests=JSON.parse(fs.readFileSync(path.join(out,'vitest.json'),'utf8'));
    report.testCounts={total:tests.numTotalTests,passed:tests.numPassedTests,failed:tests.numFailedTests};
    run(process.execPath,[path.join(root,'frontend/node_modules/vue-tsc/bin/vue-tsc.js'),'--noEmit','--project',path.join(root,'frontend/tsconfig.json')],'typecheck');
  }
  report.status='passed-with-open-quality-boundaries';
} catch (error) {report.status='failed';report.error=String(error.stack||error);process.exitCode=1;}
finally {
  for (const [p,h] of Object.entries({...historical,...runtimeHashes})) if(hash(path.join(root,p))!==h) {report.status='failed';report.concurrentInputChange=p;process.exitCode=1;}
  for(const source of frozenLabels.sources) if(hash(path.join(root,source.localPath))!==source.sha256) {report.status='failed';report.changedSource=source.file;process.exitCode=1;}
  assert.equal(hash(labelsPath),labelsSha256);
  report.finishedAt=new Date().toISOString();write('result.json',report);
  console.log(JSON.stringify({status:report.status,out,counts:report.fresh?.counts||report.cached?.counts,tests:report.testCounts,error:report.error},null,2));
}
