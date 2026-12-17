import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {root} from './environment.mjs';
const offline='.run/r40-beauty-sampling-1795876358769-d8b19d45';
const live='.run/r40-beauty-sampling-live-1795877403610-655228fd-1125-46a4-b58e-372bb24a752d';
const hash=p=>createHash('sha256').update(fs.readFileSync(path.join(root,p))).digest('hex');
const read=p=>JSON.parse(fs.readFileSync(path.join(root,p),'utf8').replace(/^\uFEFF/,''));
const write=(p,x)=>fs.writeFileSync(path.join(root,p),JSON.stringify(x,null,2)+'\n',{flag:'wx'});
const receipt=read('verification/r40-validation.json');
assert.equal(receipt.status,'code-build-passed-awaiting-live');
for(const [p,h]of Object.entries(receipt.sourceInputs))assert.equal(hash(p),h,p);
assert.equal(hash('backend/target/studio-backend-0.1.0.jar'),receipt.build.jarSha256);
const report=read(live+'/report.json'),pixels=read(live+'/pixel-protection.json'),recheck=read(offline+'/closed-core-recheck.json');
assert.equal(report.status,'passed');assert.equal(report.checks.length,6);assert.ok(report.checks.every(c=>c.passed));
assert.ok(report.isolationUnchanged&&report.port8080FinallyFree);
for(const k of ['pageErrors','httpErrors','observerErrors','cleanupErrors'])assert.deepEqual(report[k]??[],[]);
assert.equal(pixels.status,'passed');assert.equal(recheck.status,'passed');
assert.equal(pixels.reportSha256,hash(live+'/report.json'));
for(const e of pixels.exports){assert.equal(hash(e.file),e.sha256);assert.equal(e.outsideMaxChange,0);assert.equal(e.protectedCoreMaxChange,0);}
assert.equal(hash('scripts/verify-r40-beauty-sampling.py'),recheck.oracleSha256);
assert.equal(pixels.oracleSha256,recheck.oracleSha256);
const destination='verification/r40-beauty-sampling-live';
fs.mkdirSync(path.join(root,destination));
const entries=[];
function copy(source,file){fs.copyFileSync(path.join(root,source),path.join(root,file),fs.constants.COPYFILE_EXCL);const h=hash(source);assert.equal(hash(file),h);entries.push({source,file,sha256:h});}
copy(live+'/report.json',destination+'/results.json');
copy(live+'/r40-validation.json',destination+'/validation-at-run.json');
for(const name of ['pixel-protection.json','pixel-check-failed-01.json','pixel-check-before-neutral-color-fix.py',
  'group-full-six-beauty-balanced-saved-recipe.json','group-actual-face-landmarks.json','runner.mjs',
  'services-1.log','services-2.log',...Array.from({length:6},(_,i)=>`actual-export-face-${i+1}.png`)])copy(live+'/'+name,destination+'/'+name);
copy(offline+'/closed-core-recheck.json','verification/r40-beauty-sampling/closed-core-recheck.json');
for(const script of ['verify-r40-live-pixels.py','verify-r40-pixel-recheck.py','verify-r40-beauty-sampling.py','verify-r40-beauty-sampling.mjs'])
  copy('scripts/'+script,'verification/r40-beauty-sampling/'+script);
copy(receipt.frontend.log,'verification/r40-frontend-final.log');
copy(receipt.build.log,'verification/r40-build-final.log');
write(destination+'/evidence-index.json',{createdAt:new Date().toISOString(),note:'Byte-identical evidence copies; original paths inside reports remain valid relative to studio-app. Full exports and raster remain in isolated run, not a portable release package.',entries});
const replay=report.checks.at(-1).details.pixelComparison;
receipt.status='code-build-live-and-pixel-checks-passed';
receipt.live={status:'passed',report:destination+'/results.json',sha256:hash(destination+'/results.json'),checks:6,
  startedAt:report.startedAt,finishedAt:report.finishedAt,previews:report.previews.length,
  consensusFaces:report.sampling.consensusCount,overlappingConsensusFaces:report.sampling.overlapConsensusCount,
  overlappingChangedFromGeometry:report.sampling.overlapChangedFromGeometryCount,
  replay:{dimensions:replay.dimensions,changedPixels:replay.changedPixels,rgbaSha256:replay.rgbaSha256,
    filesByteIdentical:replay.filesByteIdentical,iccDifferingOffsets:replay.iccDifferingOffsets},
  isolationUnchanged:true,portFinallyFree:true,visibleBrowser:false,desktopStarted:false};
receipt.offline={report:'verification/r40-beauty-sampling/results.json',sha256:hash('verification/r40-beauty-sampling/results.json'),
  samples:5,detectedFaces:10,levels:3,records:30,independentCpuRenders:18,identicalRecipeControls:12,
  closedCoreRecheck:'verification/r40-beauty-sampling/closed-core-recheck.json',closedCoreRecheckSha256:hash('verification/r40-beauty-sampling/closed-core-recheck.json'),
  outsideMaxChange:0,closedCoreMaxChange:0,visualScope:'10 native offline comparison crops plus 2 sampling-patch overlays; limited visual review, not general quality certification'};
receipt.exportPixels={report:destination+'/pixel-protection.json',sha256:hash(destination+'/pixel-protection.json'),outsideMaxChange:0,closedCoreMaxChange:0,exports:2,layers:6,visualCrops:6};
receipt.finalSourceInputsMatch=true;
receipt.completedAt=new Date().toISOString();
receipt.phaseStatus={M2:'open',M3:'open',M4:'not-started',remainingQualityGroups:5};
receipt.releaseCreated=false;
fs.writeFileSync(path.join(root,'verification/r40-validation.json'),JSON.stringify(receipt,null,2)+'\n');
console.log(JSON.stringify({status:receipt.status,evidenceCopies:entries.length,sourceInputs:Object.keys(receipt.sourceInputs).length,releaseCreated:false}));
