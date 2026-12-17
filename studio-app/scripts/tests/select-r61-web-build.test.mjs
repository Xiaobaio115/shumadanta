import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {auditR61,atomicReplace,junit,REQUIRED_CHECKS} from '../select-r61-web-build.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const now='2026-12-14T00:00:00.000Z';
const xml='<testsuite name="cn.digitaltart.studio.ProtectedClarityTest" tests="1" failures="0" errors="0" skipped="0"><testcase name="works"/></testsuite>';
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'r61-selector-test-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const put=(p,v)=>{fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),typeof v==='string'?v:JSON.stringify(v));};
  const hash=p=>sha(fs.readFileSync(path.join(root,p)));
  const get=p=>JSON.parse(fs.readFileSync(path.join(root,p)));
  const map=paths=>Object.fromEntries(paths.map(p=>[p,hash(p)]));
  const front=['frontend/src/app.js','frontend/package.json','frontend/index.html','frontend/tsconfig.json','frontend/vite.config.js'];
  const back=['backend/src/main/App.java','backend/src/test/ProtectedClarityTest.java'];
  const runtime=['worker/studio_worker/main.py','worker/models/model.bin','worker/requirements.txt'];
  const tests=['worker/tests/test_main.py','worker/tests/fixtures/current.json'];
  for(const p of [...front,...back,...runtime,...tests,'backend/pom.xml','database/migrations/001.sql','contracts/fixtures/f.json','.venv/Scripts/python.exe','scripts/verify-r61-clarity-ui.mjs'])put(p,p);
  for(const p of ['data','backend/target','frontend/dist'])put(p+'/kept','keep');
  const buildRun='.run/build-fixture',runDir='verification/r61-clarity-runtime/run-fixture';
  for(const p of [...back,'database/migrations/001.sql','contracts/fixtures/f.json'])put(buildRun+'/source/'+p,p);
  put(buildRun+'/source/backend/pom.original.xml','backend/pom.xml');put(buildRun+'/source/backend/pom.xml','transformed pom');put(buildRun+'/source/backend/src/main/resources/static/index.html','compiled UI');
  const frozen=[...back,'database/migrations/001.sql','contracts/fixtures/f.json','backend/pom.original.xml','backend/pom.xml','backend/src/main/resources/static/index.html'].map(p=>buildRun+'/source/'+p);
  put(buildRun+'/build/studio-backend-0.1.0.jar','new jar');put('releases/old.jar','old jar');
  put(buildRun+'/reports/TEST-clarity.xml',xml);for(const p of ['typecheck.log','frontend-tests.log','frontend-build.log','maven.log'])put(buildRun+'/'+p,'BUILD SUCCESS');put(buildRun+'/evidence.json','{}');
  put(buildRun+'/frontend-tests.json',{success:true,numTotalTests:1,numPassedTests:1,numFailedTests:0,numPendingTests:0,numTodoTests:0,numFailedTestSuites:0,numPendingTestSuites:0,testResults:[{status:'passed',assertionResults:[{status:'passed'}]}]});
  const b={status:'passed',startedAt:now,finishedAt:now,runDir:buildRun,exitStatus:0,command:{args:['package'],offline:true,windowsHide:true},frontendInputsUnchanged:true,sourceCopyUnchanged:true,protectedBuildsUnchanged:true,officialDataUnchanged:true,frontendInputs:map(front),inputs:map(frozen),webJar:{path:buildRun+'/build/studio-backend-0.1.0.jar',sha256:hash(buildRun+'/build/studio-backend-0.1.0.jar')},suites:[{file:buildRun+'/reports/TEST-clarity.xml',sha256:hash(buildRun+'/reports/TEST-clarity.xml'),name:'cn.digitaltart.studio.ProtectedClarityTest',tests:1,failures:0,errors:0,skipped:0}],totals:{tests:1,failures:0,errors:0,skipped:0},evidence:[{file:buildRun+'/evidence.json',sha256:hash(buildRun+'/evidence.json')}]};put('build.json',b);
  put('worker-evidence/tests.xml',xml);put('worker-evidence/tests.log','1 passed');
  const w={status:'passed',startedAt:now,finishedAt:now,exitCode:0,runtimeFilesUnchanged:true,testFilesUnchanged:true,runtimeFileHashes:map(runtime),testFileHashes:map(tests),evidenceHashes:map(['worker-evidence/tests.xml','worker-evidence/tests.log']),tests:1,failures:0,errors:0,skipped:0,command:['python','-m','pytest','tests']};put('worker.json',w);
  put('old-worker.json',w);put('old-receipt.json',{worker:{receipt:{file:'old-worker.json',sha256:hash('old-worker.json')}}});
  const pointer={version:1,databaseVersion:4,jar:'releases/old.jar',sha256:hash('releases/old.jar'),sourceReceipt:'old-receipt.json'};put('releases/current-web-build.json',pointer);
  put(runDir+'/runner.mjs','scripts/verify-r61-clarity-ui.mjs');put('sample.jpg','licensed');put('sample-manifest.json','{}');put(runDir+'/export.png','pixels');put(runDir+'/screen.png','screen');
  const identity=pid=>({pid,created:100+pid,parent:42,command:['owned',String(pid)]});
  const ids=[identity(1),identity(2),identity(3),identity(4)],browser=identity(5),stopped={stopped:[],alreadyExited:[browser],remaining:[]};
  const artifact={file:runDir+'/export.png',sha256:hash(runDir+'/export.png'),jobId:'job',photoId:'photo',request:{previewQuality:'EXACT'},attempts:[{job_id:'job',state:'SUCCEEDED',worker_id:'cpu-real'}]};
  const eq={pixelsEqual:true,differentChannels:0,fileBytesEqual:false};
  const f={schemaVersion:1,requiredChecks:REQUIRED_CHECKS,status:'passed',startedAt:now,finishedAt:now,runDir,checks:REQUIRED_CHECKS.map(name=>({name,passed:true,at:now,result:{}})),build:{report:'build.json',sha256:hash('build.json'),jar:b.webJar.path,jarSha256:b.webJar.sha256},runner:{file:'scripts/verify-r61-clarity-ui.mjs',sha256:hash('scripts/verify-r61-clarity-ui.mjs')},sourceInputs:{...b.frontendInputs,...map(back)},productInputs:map(['frontend/src/app.js',...back]),buildInputs:b.inputs,backendSourceBindings:back.map(p=>({current:p,frozen:buildRun+'/source/'+p,sha256:hash(p)})),workerSources:map([runtime[0]]),workerInputs:map(runtime),modelHashes:{'model.bin':hash(runtime[1])},workerRuntime:{python:'.venv/Scripts/python.exe',pythonSha256:hash('.venv/Scripts/python.exe'),cwd:'worker',module:'studio_worker',bytecodeDisabled:true},workerBytecodeBefore:{},workerBytecodeAfter:{},protectedBefore:Object.fromEntries(['data','backend/target','frontend/dist'].map(p=>[p,map([p+'/kept'])])),protectedUnchanged:{data:true,'backend/target':true,'frontend/dist':true},isolation:{data:runDir+'/data',headless:true,windowsHide:true,noRecursiveRunDiscovery:true},identities:ids,browserIdentities:[browser],browserCleanup:stopped,lifecycle:[1,2].flatMap(g=>[{event:'started',generation:g,role:'backend',pid:ids[(g-1)*2].pid},{event:'started',generation:g,role:'worker',pid:ids[(g-1)*2+1].pid},{event:'ready',generation:g,jarSha256:b.webJar.sha256,workerOnline:true,workerConfigured:true},{event:'stopped',generation:g,stopped:[],alreadyExited:ids.slice((g-1)*2,g*2),remaining:[]}]),sources:[{file:'sample.jpg',sha256:hash('sample.jpg'),license:'CC0',author:'author',sourceUrl:'official',manifest:'sample-manifest.json',manifestSha256:hash('sample-manifest.json')}],records:[artifact],screenshots:[{file:runDir+'/screen.png',sha256:hash(runDir+'/screen.png')}],modes:['studio','creative'].map(mode=>({mode,applyCount:0,undoCount:1,redoCount:1,liveDrafts:[{formalUnchanged:true,request:{previewQuality:'EXACT'}}],saved:Object.fromEntries(['legacy','zero','protected'].map(k=>[k,{after:{currentRevision:{recipe:{}}}}])),preview:Object.fromEntries(['legacy','zero','protected'].map(k=>[k,artifact])),exports:Object.fromEntries(['legacy','zero','protected'].map(k=>[k,artifact])),pixelComparisons:{undo:eq,redo:eq,restoredStrength:eq,legacy:{differentPixels:2,alphaEqual:true},zero:{differentPixels:1,alphaEqual:true}}})),restart:{sameJarSha256:b.webJar.sha256,restarts:1,formalUnchanged:true,cleanDraft:true,replays:['creative','studio'].flatMap(mode=>['legacy','protected','zero'].map(variant=>({mode,variant,previewPixelComparison:eq,exportPixelComparison:eq})))}};
  for(const k of ['sourceInputsUnchanged','productSourcesUnchanged','buildInputsUnchanged','workerSourcesUnchanged','workerInputsUnchanged','workerBytecodeUnchanged','modelHashesUnchanged','workerRuntimeUnchanged','inputSampleUnchanged','jarUnchanged','buildReportUnchanged','runnerUnchanged'])f[k]=true;
  put('workflow.json',f);
  const args=['--build=build.json','--worker=worker.json','--workflow=workflow.json'];
  return {root,put,get,hash,b,w,f,args,pointer,run:options=>auditR61({root,args,...options})};
}

test('default check-only: no pointer/global evidence mutation, no launch, inherited scope explicit',t=>{
  const x=fixture(t),r=x.run();assert.equal(r.status,'passed',r.error);assert.equal(r.selected,false);assert.deepEqual(x.get('releases/current-web-build.json'),x.pointer);assert.equal(fs.existsSync(path.join(x.root,'verification/R61-EVIDENCE.json')),false);assert.equal(r.qualityComplete,false);assert.equal(r.inherited.rerun,false);
});
test('select retains old JAR and publishes atomic evidence',t=>{const x=fixture(t),r=x.run({args:[...x.args,'--select']});assert.equal(r.status,'passed',r.error);assert.equal(r.selected,true);assert.equal(x.get('releases/current-web-build.json').sha256,x.b.webJar.sha256);assert.equal(fs.readFileSync(path.join(x.root,'releases/old.jar'),'utf8'),'old jar');assert.equal(x.get('verification/R61-EVIDENCE.json').report.sha256,x.hash(r.runDir+'/report.json'));});
const cases={
  'empty checks':x=>{x.f.checks=[];x.put('workflow.json',x.f);},
  'duplicate check':x=>{x.f.checks[6]=x.f.checks[0];x.put('workflow.json',x.f);},
  'failed check':x=>{x.f.checks[0].passed=false;x.put('workflow.json',x.f);},
  'missing frontend hash':x=>{delete x.b.frontendInputs['frontend/src/app.js'];x.put('build.json',x.b);},
  'new frontend file':x=>x.put('frontend/src/new.js','added'),
  'deleted frontend file':x=>fs.unlinkSync(path.join(x.root,'frontend/src/app.js')),
  'new backend file':x=>x.put('backend/src/new.java','added'),
  'new frozen input':x=>x.put(x.b.runDir+'/source/new','added'),
  'new worker module':x=>x.put('worker/studio_worker/new.py','added'),
  'new worker test resource':x=>x.put('worker/tests/new.json','added'),
  'missing test hash':x=>{delete x.w.testFileHashes['worker/tests/test_main.py'];x.put('worker.json',x.w);},
  'inherited backend tests':x=>{x.b.backendTestEvidence={kind:'inherited-exact-inputs'};x.put('build.json',x.b);},
  'JUnit actual failed':x=>x.put('worker-evidence/tests.xml',xml.replace('<testcase name="works"/>','<testcase name="works"><failure/></testcase>')),
  'remaining browser':x=>{x.f.browserCleanup.remaining=[123];x.put('workflow.json',x.f);},
  'uncovered service':x=>{x.f.lifecycle.at(-1).alreadyExited=[];x.put('workflow.json',x.f);},
  'cleanup error':x=>{x.f.cleanupError='failed';x.put('workflow.json',x.f);},
  'false unchanged':x=>{x.f.workerInputsUnchanged=false;x.put('workflow.json',x.f);},
  'wrong workflow JAR':x=>{x.f.build.jarSha256='0'.repeat(64);x.put('workflow.json',x.f);},
  'protected directory changed':x=>x.put('data/kept','changed'),
  'pixel replay failed':x=>{x.f.restart.replays[0].previewPixelComparison={pixelsEqual:false,differentChannels:1};x.put('workflow.json',x.f);},
  'artifact hash missing':x=>{delete x.f.records[0].sha256;x.put('workflow.json',x.f);},
};
for(const [name,mutate] of Object.entries(cases))test('reject '+name,t=>{const x=fixture(t);mutate(x);const r=x.run({args:[...x.args,'--select']});assert.equal(r.status,'failed',name);assert.deepEqual(x.get('releases/current-web-build.json'),x.pointer);});
test('current baseline plus delta is explicit, not full suite freeze',t=>{const x=fixture(t);x.put('source-manifest.json',{capturedAt:now,files:[{path:'worker/tests/fixtures/current.json',sha256:x.hash('worker/tests/fixtures/current.json')}]});x.put('worker-full.xml',xml);x.put('worker-full.log','1 passed');x.put('worker.json',{startedAt:now,finishedAt:now,exitCode:0,sourceManifest:'source-manifest.json',sourceChangesDuringSuite:[],command:x.w.command});const r=x.run();assert.equal(r.status,'passed',r.error);assert.equal(r.workerBinding.fullInventoryFrozenDuringSuite,false);});
test('baseline coverage gap remains a failure with named gap',t=>{const x=fixture(t);delete x.w.testFileHashes['worker/tests/fixtures/current.json'];x.put('old-worker.json',x.w);x.put('old-receipt.json',{worker:{receipt:{file:'old-worker.json',sha256:x.hash('old-worker.json')}}});x.put('source-manifest.json',{capturedAt:now,files:[{path:'worker/studio_worker/main.py',sha256:x.hash('worker/studio_worker/main.py')}]});x.put('worker.json',{startedAt:now,finishedAt:now,exitCode:0,sourceManifest:'source-manifest.json',sourceChangesDuringSuite:[],command:x.w.command});const r=x.run();assert.equal(r.status,'failed');assert.deepEqual(r.workerBinding.gaps,['worker/tests/fixtures/current.json']);});
for(const stage of ['beforePublish','beforeCommit'])test('pointer competitor '+stage+' is preserved',t=>{const x=fixture(t);const competing={...x.pointer,selectedAt:'competitor'};const r=x.run({args:[...x.args,'--select'],hooks:{[stage]:()=>x.put('releases/current-web-build.json',competing)}});assert.equal(r.status,'failed');assert.deepEqual(x.get('releases/current-web-build.json'),competing);});
test('postcommit failure rolls pointer back',t=>{const x=fixture(t),r=x.run({args:[...x.args,'--select'],hooks:{beforeEvidence:()=>{throw Error('disk failure');}}});assert.equal(r.status,'failed');assert.equal(r.selected,false);assert.deepEqual(x.get('releases/current-web-build.json'),x.pointer);});
test('postcommit competitor is never rolled over',t=>{const x=fixture(t),competing={...x.pointer,selectedAt:'competitor'},r=x.run({args:[...x.args,'--select'],hooks:{afterCommit:()=>x.put('releases/current-web-build.json',competing)}});assert.equal(r.status,'failed');assert.ok(r.rollbackError);assert.deepEqual(x.get('releases/current-web-build.json'),competing);});
test('shared lock refuses competing selector without deleting its lock',t=>{const x=fixture(t);x.put('.run/r60-selector.lock','other');const r=x.run();assert.equal(r.status,'failed');assert.equal(fs.readFileSync(path.join(x.root,'.run/r60-selector.lock'),'utf8'),'other');assert.equal(fs.existsSync(path.join(x.root,'.run/r59-selector.lock')),false);});
test('input added during audit is caught',t=>{const x=fixture(t),r=x.run({hooks:{beforePublish:()=>x.put('worker/tests/added.json','added')}});assert.equal(r.status,'failed');});
test('optional mock remains independent and requires cleanup',t=>{const x=fixture(t);x.put('mock/completion.json',{exitCode:0,serverExited:true,portClosed:true,headless:true,windowsHide:true,reuseExistingServer:false});x.put('mock/results.json',{stats:{expected:1,unexpected:0,flaky:0,skipped:0},suites:[{specs:[{ok:true,tests:[{status:'expected',expectedStatus:'passed',results:[{status:'passed'}]}]}]}]});let r=x.run({args:[...x.args,'--browser=mock/completion.json']});assert.equal(r.status,'passed',r.error);assert.equal(r.checks.at(-1).result.sameJar,false);x.put('mock/completion.json',{exitCode:0,serverExited:false});r=x.run({args:[...x.args,'--browser=mock/completion.json']});assert.equal(r.status,'failed');});
test('atomic replacement handles write failure and comparison without temp leaks',t=>{const x=fixture(t),p=path.join(x.root,'atomic');fs.writeFileSync(p,'old');assert.throws(()=>atomicReplace(p,Buffer.from('new'),{expected:Buffer.from('wrong')}),/Concurrent/);assert.equal(fs.readFileSync(p,'utf8'),'old');const io={...fs,writeFileSync(){throw Error('disk');}};assert.throws(()=>atomicReplace(p,'new',{io}),/disk/);assert.deepEqual(fs.readdirSync(x.root).filter(n=>n.startsWith('atomic')),['atomic']);});
test('JUnit rejects empty, skipped, nested failures, malformed count and entities',()=>{for(const s of ['',xml.replace('tests="1"','tests="2"'),xml.replace('/>','><skipped/></testcase>'),'<!DOCTYPE xml>'+xml])assert.throws(()=>junit(s));});
for(const mode of ['match','missing','mismatch'])test('historical chroma fixture evidence '+mode,t=>{
  const x=fixture(t),p='worker/tests/fixtures/r43-chroma-replay.json';x.put(p,'old frozen fixture');
  if(mode!=='missing')x.put('verification/R43-EVIDENCE.json',{files:[{path:p,sha256:mode==='match'?x.hash(p):'0'.repeat(64)}]});
  x.put('source-manifest.json',{capturedAt:now,files:[{path:'worker/tests/fixtures/current.json',sha256:x.hash('worker/tests/fixtures/current.json')}]});
  x.put('worker-full.xml',xml);x.put('worker-full.log','1 passed');x.put('worker.json',{startedAt:now,finishedAt:now,exitCode:0,sourceManifest:'source-manifest.json',sourceChangesDuringSuite:[],command:x.w.command});
  const r=x.run();assert.equal(r.status,mode==='match'?'passed':'failed',r.error);if(mode==='match'){assert.equal(r.workerBinding.historicalFixture.rerun,false);assert.equal(r.workerBinding.fullInventoryFrozenDuringSuite,false);}
});
test('new frozen file during publish is rejected',t=>{const x=fixture(t),r=x.run({hooks:{beforePublish:()=>x.put(x.b.runDir+'/source/late','added')}});assert.equal(r.status,'failed');});
test('concurrent evidence edit causes pointer rollback and preserves other evidence',t=>{const x=fixture(t);x.put('verification/R61-EVIDENCE.json',{old:true});const r=x.run({args:[...x.args,'--select'],hooks:{beforeEvidence:()=>x.put('verification/R61-EVIDENCE.json',{competitor:true})}});assert.equal(r.status,'failed');assert.equal(r.selected,false);assert.deepEqual(x.get('releases/current-web-build.json'),x.pointer);assert.deepEqual(x.get('verification/R61-EVIDENCE.json'),{competitor:true});});
