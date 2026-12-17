import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {root} from './environment.mjs';

// Aggregate the completed R41 run only after its service/browser cleanup and replay checks.
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const rel=p=>path.relative(root,p).replaceAll('\\','/');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const resolve=p=>path.resolve(root,p);
const reportPath=resolve(process.argv[2]||'');
assert.ok(rel(reportPath).startsWith('.run/r41-face-provenance-live-') && path.basename(reportPath)==='report.json');
const live=read(reportPath),receiptPath=resolve('verification/r41-validation.json'),receipt=read(receiptPath);
assert.equal(live.status,'passed');assert.equal(live.checks.length,13);assert.ok(live.checks.every(c=>c.passed===true));
for(const k of ['pageErrors','httpErrors','observerErrors','cleanupErrors'])assert.deepEqual(live[k]??[],[],k);
assert.equal(live.port8080FinallyFree,true);assert.equal(live.isolationUnchanged,true);
assert.equal(live.buildReceiptSnapshot.unchanged,true);assert.equal(sha(live.buildReceiptSnapshot.file),live.buildReceiptSnapshot.sha256);
assert.equal(receipt.status,'code-build-passed-awaiting-live');assert.deepEqual(read(live.buildReceiptSnapshot.file),receipt);
assert.equal(receipt.frontend.passed,1399);assert.equal(receipt.frontend.failed,0);assert.equal(receipt.frontend.files,59);
assert.equal(Object.keys(receipt.sourceInputs).length,322);assert.equal(receipt.build.status,'passed');
for(const [p,h]of Object.entries(receipt.sourceInputs))assert.equal(sha(resolve(p)),h,'Source changed: '+p);
assert.equal(sha(resolve('backend/target/studio-backend-0.1.0.jar')),receipt.build.jarSha256);
for(const [p,h]of Object.entries(receipt.build.webFiles))assert.equal(sha(resolve('frontend/dist/'+p)),h);
assert.equal(sha(resolve('scripts/verify-r41-face-provenance-live.mjs')),sha(path.join(path.dirname(reportPath),'runner.mjs')));
const prior=read(resolve('verification/r40-validation.json'));
const changes=Object.keys(receipt.sourceInputs).filter(p=>prior.sourceInputs[p]!==receipt.sourceInputs[p]).sort();
assert.deepEqual(changes,['frontend/src/components/ParametricControls.vue','frontend/src/stores/parametric-geometry.ts',
  'frontend/tests/r41-face-instance.test.ts','frontend/tests/r41-face-provenance.test.ts'].sort());
const index=read(resolve('verification/r41-face-provenance/completed-code-evidence-index.json'));
for(const c of index.copies)assert.equal(sha(resolve(c.copy)),c.sha256,'Completed evidence changed: '+c.copy);
const instanceBefore=read(resolve('verification/r41-face-provenance/instance-before-report.json'));
const instanceAfter=read(resolve('verification/r41-face-provenance/instance-after-report.json'));
assert.equal(instanceBefore.tests.numFailedTests,3);assert.equal(instanceBefore.tests.numPassedTests,3);
assert.equal(instanceAfter.tests.numPassedTests,6);assert.equal(instanceAfter.tests.numFailedTests,0);
assert.equal(instanceBefore.testSha256,instanceAfter.testSha256);
assert.equal(sha(resolve('frontend/tests/r41-face-instance.test.ts')),instanceAfter.testSha256);
assert.equal(sha(resolve('frontend/src/stores/parametric-geometry.ts')),instanceAfter.executedStoreSha256);
const groupBefore=read(resolve('verification/r41-face-provenance/before-final.json'));
const groupAfter=read(resolve('verification/r41-face-provenance/provenance-after-completed.json'));
assert.equal(groupBefore.tests.numFailedTests,14);assert.equal(groupBefore.tests.numPassedTests,3);
assert.equal(groupAfter.tests.numPassedTests,17);assert.equal(groupAfter.tests.numFailedTests,0);
assert.equal(sha(resolve('frontend/src/stores/parametric-geometry.ts')),groupAfter.executedStoreSha256);
assert.equal(live.finalReplay.pixelComparison.passed,true);assert.equal(live.finalReplay.freshBrowserContext,true);
assert.equal(sha(live.finalReplay.savedRecipeFile),live.finalReplay.savedRecipeSha256);
const target=resolve('verification/r41-face-provenance-live');fs.mkdirSync(target,{recursive:true});
const copies=[];
function copy(source,name){
 const output=path.join(target,name);fs.copyFileSync(source,output,fs.constants.COPYFILE_EXCL);
 assert.equal(sha(source),sha(output));
 copies.push({source:rel(source),copy:rel(output),bytes:fs.statSync(output).size,sha256:sha(output)});
 return rel(output);
}
copy(reportPath,'report.json');copy(path.join(path.dirname(reportPath),'runner.mjs'),'runner.mjs');
copy(live.buildReceiptSnapshot.file,'validation-at-live-start.json');copy(live.finalReplay.savedRecipeFile,'saved-recipe.json');
copy(live.finalReplay.first.file,'before-restart.png');copy(live.finalReplay.second.file,'after-restart.png');
copy(resolve('scripts/verify-r37-png-replay.py'),'png-replay-comparator.py');
fs.writeFileSync(path.join(target,'evidence-index.json'),JSON.stringify({status:'passed',copies},null,2)+'\n',{flag:'wx'});
receipt.live={status:'passed',checks:13,report:rel(reportPath),reportSha256:sha(reportPath),
 evidenceIndex:rel(path.join(target,'evidence-index.json')),startedAt:live.startedAt,finishedAt:live.finishedAt,
 isolationUnchanged:true,port8080FinallyFree:true,buildReceiptSnapshot:live.buildReceiptSnapshot,
 pixelComparison:live.finalReplay.pixelComparison,boundary:live.boundary};
receipt.regressions={groupId:{before:{passed:3,failed:14},after:{passed:17,failed:0},note:'12 unauthorized edits, 1 manual-body false rejection, 1 different rejection category'},
 instance:{before:{passed:3,failed:3},after:{passed:6,failed:0},note:'2 stale-proof restorations and 1 reused-instance identity; included in the 1399 total'}};
receipt.status='code-build-live-and-replay-passed';receipt.completedAt=new Date().toISOString();
receipt.releaseCreated=false;receipt.stage2And3='open';receipt.stage4='not-started';
fs.writeFileSync(receiptPath,JSON.stringify(receipt,null,2)+'\n');
const consistency={status:'passed',finishedAt:receipt.completedAt,scope:'Final R41 source/build/evidence consistency; no additional test run',
 sourceCount:322,sourceChangesFromR40:changes,sourceInputsUnchanged:true,jarSha256:receipt.build.jarSha256,
 embeddedStaticMatchesValidatedBuild:true,staticFiles:Object.keys(receipt.build.webFiles).length,
 finalReceiptSha256:sha(receiptPath),codeEvidenceIndexSha256:sha(resolve('verification/r41-face-provenance/completed-code-evidence-index.json')),
 liveEvidenceIndexSha256:sha(path.join(target,'evidence-index.json')),releaseCreated:false,
 preservedR39PackageSha256:sha(resolve('releases/digitaltart-r39-local-web.zip'))};
fs.writeFileSync(resolve('verification/r41-final-consistency.json'),JSON.stringify(consistency,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:receipt.status,sourceCount:322,frontend:1399,liveChecks:13,copies:copies.length,jar:receipt.build.jarSha256}));
