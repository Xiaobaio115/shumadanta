import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = p => path.relative(root, p).replaceAll('\\', '/');
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const replay = process.argv[2] === '--replay';
assert.equal(process.argv.length, replay ? 4 : 3, 'Pass frozen labels.json, or --replay baseline report.json');
const baselineFile = replay ? path.resolve(root,process.argv[3]) : null;
const baseline = replay ? JSON.parse(fs.readFileSync(baselineFile,'utf8')) : null;
if (baseline) { assert.equal(baseline.status,'evaluation-complete'); assert.ok(baseline.freshInference); }
const labelFile = path.resolve(root, replay ? baseline.labels.path : process.argv[2]);
assert.ok(rel(labelFile).startsWith('.run/r43-culling-holdout-'));
const labels = JSON.parse(fs.readFileSync(labelFile, 'utf8'));
assert.equal(labels.version, 'r43-culling-holdout-v1');
assert.ok(Date.parse(labels.frozenAt) < Date.now());
assert.equal(labels.sources.length, new Set(labels.sources.map(s => s.sha256)).size);
assert.ok(labels.sources.length && labels.labels.length);
for (const label of labels.labels) {
  assert.ok(labels.sources.some(s => s.file === label.file));
  assert.equal(label.eyes.length, 2);
  assert.ok(label.eyes.every(s => ['CLOSED', 'OPEN', 'UNKNOWN'].includes(s)));
  assert.equal(label.region.length, 4);
  assert.ok(label.region.every(n => Number.isFinite(n) && n >= 0 && n <= 1));
  assert.ok(label.region[0] < label.region[2] && label.region[1] < label.region[3]);
}
const out = path.join(root, '.run', 'r43-culling-holdout-eval-' + randomUUID());
fs.mkdirSync(out);
const write = (name, data) => fs.writeFileSync(path.join(out, name), JSON.stringify(data, null, 2) + '\n', {flag:'wx'});
fs.copyFileSync(labelFile, path.join(out, 'labels.frozen.json'), fs.constants.COPYFILE_EXCL);
const inputHashes = {...labels.productHashes, [rel(labelFile)]:hash(labelFile)};
if (replay) {
  assert.equal(hash(labelFile), baseline.labels.sha256);
  // Reuse raw model outputs only when every Worker source/model remains identical.
  for (const p of Object.keys(inputHashes)) if (p.startsWith('frontend/')) inputHashes[p]=hash(path.join(root,p));
  inputHashes[rel(baselineFile)]=hash(baselineFile);
  const cached=path.join(path.dirname(baselineFile),'fresh-landmarks.json');
  const receipt=baseline.artifacts.find(r=>r.path===rel(cached));assert.ok(receipt);assert.equal(hash(cached),receipt.sha256);
  inputHashes[rel(cached)]=receipt.sha256;
  fs.copyFileSync(cached,path.join(out,'fresh-landmarks.json'),fs.constants.COPYFILE_EXCL);
}
for (const source of labels.sources) {
  assert.ok(source.localPath.startsWith('.run/r43-culling-holdout-') && !source.localPath.includes('..'));
  inputHashes[source.localPath] = source.sha256;
}
for (const p of ['scripts/verify-r43-culling-holdout.mjs', 'scripts/verify-r43-culling-holdout.py', 'releases/current-web-build.json']) inputHashes[p] = hash(path.join(root, p));
const checkInputs = () => {for (const [p,h] of Object.entries(inputHashes)) assert.equal(hash(path.join(root,p)),h,p);};
checkInputs();
write('inputs.frozen.json', {frozenAt:new Date().toISOString(), inputHashes});
const report = {version:1, scope:replay?'Post-fix culling regression using frozen model outputs; no independent accuracy claim':'Source-disjoint culling pilot with labels frozen before fresh inference', startedAt:new Date().toISOString(), status:'running', out:rel(out),
  labels:{path:rel(labelFile), sha256:hash(labelFile), frozenAt:labels.frozenAt}, inputHashes,
  productChanged:replay, thresholdTuning:false, freshInference:!replay, independentPostFixEvaluation:false, humanAdjudication:false, stageClosure:false,
  baselineWebBuild:labels.webBuild, browserRerun:false, baselineReport:replay?{path:rel(baselineFile),sha256:hash(baselineFile)}:null,
  limitations:['Single Codex visual annotator; no independent human adjudication.', 'Ten selected photographs and eleven foreground targets are not representative of a population.', 'Source-disjoint from project development inputs; model-training overlap is unknown.', 'Unknown eyes and undetected targets remain explicit. Other background detections are listed but not scored.']};
console.log(rel(out));
try {
  if (!replay) {
  const python = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const result = spawnSync(python, ['-B', '-X', 'utf8', 'scripts/verify-r43-culling-holdout.py', root, out], {
    cwd:root, windowsHide:true, encoding:'utf8', timeout:240000, maxBuffer:12*1024*1024,
    env:{...process.env,TMP:out,TEMP:out,TMPDIR:out,PYTHONDONTWRITEBYTECODE:'1',MPLCONFIGDIR:path.join(out,'matplotlib-cache'),MPLBACKEND:'Agg',OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',STUDIO_DATA_DIR:path.join(out,'worker-data')},
  });
  fs.writeFileSync(path.join(out, 'inference.log'), (result.stdout || '') + (result.stderr || ''), {flag:'wx'});
  report.inferenceExitCode = result.status;
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'Inference failed; see inference.log');
  }
  checkInputs();
  const inference = JSON.parse(fs.readFileSync(path.join(out,'fresh-landmarks.json'),'utf8'));
  assert.equal(inference.samples.length, labels.sources.length);
  const require = createRequire(path.join(root,'frontend/package.json'));
  const ts = require('typescript');
  require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
  const {reviewFaces} = require(path.join(root,'frontend/src/domain/culling-faces.ts'));
  const used = new Map();
  report.rows = labels.labels.map(label => {
    const sample = inference.samples.find(s => s.file === label.file);
    assert.equal(sample.sourceSha256, labels.sources.find(s => s.file === label.file).sha256);
    const detection = sample.metrics.faceDetection;
    const before = JSON.stringify(detection);
    const reviews = reviewFaces(detection,detection);
    assert.equal(JSON.stringify(detection), before, 'Review must not mutate detection');
    const [x1,y1,x2,y2] = label.region;
    const matches = detection.faces.filter(f => f.x+f.width/2 >= x1 && f.x+f.width/2 <= x2 && f.y+f.height/2 >= y1 && f.y+f.height/2 <= y2);
    const face = matches.length === 1 ? matches[0] : null;
    if (face) { const key=label.file+':'+face.id; assert.ok(!used.has(key),'One detection matched multiple targets'); used.set(key,true); }
    const measured = face ? reviews.find(r => r.id === face.id) : null;
    return {...label, faceId:face?.id ?? null, matching:matches.length===1?'UNIQUE':matches.length?'AMBIGUOUS':'UNDETECTED',
      hints:measured?.expression.eyes.map(e => e.hint) ?? ['UNDETECTED','UNDETECTED'], measured};
  });
  report.unscoredDetections = inference.samples.flatMap(s => s.metrics.faceDetection.faces.filter(f => !used.has(s.file+':'+f.id)).map(f => ({file:s.file, faceId:f.id, box:[f.x,f.y,f.width,f.height]})));
  const eyes = report.rows.flatMap(r => r.eyes.map((truth,i) => ({file:r.file,target:r.target,side:i===0?'screen-left':'screen-right',truth,hint:r.hints[i],matching:r.matching})));
  report.confusion = {};
  for (const e of eyes) {report.confusion[e.truth]??={}; report.confusion[e.truth][e.hint]=(report.confusion[e.truth][e.hint]||0)+1;}
  report.counts = {photos:labels.sources.length,targets:report.rows.length,matchedTargets:report.rows.filter(r=>r.matching==='UNIQUE').length,closed:eyes.filter(e=>e.truth==='CLOSED').length,
    closedFlagged:eyes.filter(e=>e.truth==='CLOSED'&&e.hint==='CLOSED').length,open:eyes.filter(e=>e.truth==='OPEN').length,falseClosedOnOpen:eyes.filter(e=>e.truth==='OPEN'&&e.hint==='CLOSED').length,
    unknown:eyes.filter(e=>e.truth==='UNKNOWN').length,closedOnUnknown:eyes.filter(e=>e.truth==='UNKNOWN'&&e.hint==='CLOSED').length,openSignalOnUnknown:eyes.filter(e=>e.truth==='UNKNOWN'&&e.hint==='OPEN_SIGNAL').length};
  report.closedMisses = eyes.filter(e=>e.truth==='CLOSED'&&e.hint!=='CLOSED');
  report.falseClosed = eyes.filter(e=>e.truth==='OPEN'&&e.hint==='CLOSED');
  report.qualityGate = 'open-needs-broader-independent-human-review';
  report.status = replay ? 'regression-complete' : 'evaluation-complete'; // Completion is not a quality pass.
  checkInputs(); report.inputsUnchanged = true;
} catch (error) {
  report.status='failed'; report.error=String(error.stack || error); process.exitCode=1;
} finally {
  report.finishedAt=new Date().toISOString();
  report.artifacts=fs.readdirSync(out).filter(f=>fs.statSync(path.join(out,f)).isFile()).map(f=>({path:rel(path.join(out,f)),sha256:hash(path.join(out,f))}));
  write('report.json',report);
  console.log(JSON.stringify({status:report.status,counts:report.counts,report:rel(path.join(out,'report.json')),error:report.error},null,2));
}
