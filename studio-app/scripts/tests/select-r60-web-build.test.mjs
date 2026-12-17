// Fixtures are disposable projects; never run --select or touch real receipts/products.
// Run: node --test scripts/tests/select-r60-web-build.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import {auditR60, atomicReplace, adaptAssistantWorkflow} from '../select-r60-web-build.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function fixture(t) {
  const parent = fs.realpathSync(os.tmpdir()), root = fs.mkdtempSync(path.join(parent, 'r60-selector-test-'));
  t.after(() => {
    const actual = fs.realpathSync(root);
    assert.equal(path.dirname(actual), parent); assert.ok(path.basename(actual).startsWith('r60-selector-test-'));
    fs.rmSync(actual, {recursive: true, force: true});
  });
  const p = name => path.join(root, name);
  const write = (name, data) => { fs.mkdirSync(path.dirname(p(name)), {recursive: true}); fs.writeFileSync(p(name), data); };
  const json = (name, value) => write(name, JSON.stringify(value, null, 2) + '\n');
  const digest = name => hash(fs.readFileSync(p(name)));
  const map = names => Object.fromEntries(names.map(n => [n, digest(n)]));
  const frontend = ['frontend/src/stores/assistant.ts','frontend/src/domain/export-batches.ts','frontend/src/main.ts',
    'frontend/public/sample.txt','frontend/package.json','frontend/package-lock.json','frontend/index.html',
    'frontend/tsconfig.json','frontend/vite.config.ts','frontend/config/theme.json'];
  const backend = ['backend/src/main/App.java','backend/src/test/AppTest.java'];
  const other = ['backend/pom.xml','database/migrations/001.sql','contracts/fixtures/a.json'];
  const runtime = ['worker/studio_worker/main.py','worker/models/model.bin','worker/requirements.txt'];
  const workerTests = ['worker/tests/test_main.py'], tests = ['frontend/tests/old.test.ts'];
  const official = ['data/keep.txt','backend/target/keep.jar','frontend/dist/keep.js'];
  for (const f of [...frontend, ...backend, ...other, ...runtime, ...workerTests, ...tests, ...official]) write(f, 'original:' + f);
  write('worker/studio_worker/__pycache__/main.pyc','cached');
  write('.venv/Scripts/python.exe','python');
  const workerRuntime = {python: '.venv/Scripts/python.exe', pythonSha256: digest('.venv/Scripts/python.exe'), cwd: 'worker', module: 'studio_worker', bytecodeDisabled: true};
  const protections = Object.fromEntries(['data','backend/target','frontend/dist'].map((d,i) => [d,map([official[i]])]));
  const oldRun = '.run/old-build', newRun = '.run/new-build';
  function makeBuild(runDir, jarText, front) {
    write(runDir + '/build/studio-backend-0.1.0.jar', jarText);
    const inputs = {};
    for (const f of [...backend, ...other.filter(p => p !== 'backend/pom.xml')]) {
      const target = runDir + '/source/' + f; write(target, fs.readFileSync(p(f))); inputs[target] = digest(target);
    }
    for (const [f, data] of [['backend/pom.original.xml', fs.readFileSync(p('backend/pom.xml'))],
      ['backend/pom.xml','<project><directory>' + p(runDir).replaceAll('\\','/') + '/build</directory></project>'],
      ['backend/src/main/resources/static/app.js', 'generated ' + jarText]]) {
      const target = runDir + '/source/' + f; write(target,data); inputs[target] = digest(target);
    }
    for (const log of ['typecheck.log','frontend-tests.log','frontend-build.log','maven.log']) write(runDir + '/' + log, 'BUILD SUCCESS\n');
    json(runDir + '/frontend-tests.json',{success:true,numTotalTests:1,numPassedTests:1,numFailedTests:0,numPendingTests:0,numTodoTests:0,numFailedTestSuites:0,numPendingTestSuites:0,
      testResults:[{status:'passed',assertionResults:[{status:'passed'}]}]});
    return {status:'passed',runDir,exitStatus:0,frontendInputsUnchanged:true,sourceCopyUnchanged:true,
      command:{args:['package']},webJar:{path:runDir+'/build/studio-backend-0.1.0.jar',sha256:digest(runDir+'/build/studio-backend-0.1.0.jar')},
      inputs, frontendInputs:front, protectedBuildsUnchanged:true,officialDataUnchanged:true,officialDataBefore:protections.data,protectedBefore:protections};
  }
  const oldFront = map(frontend), oldBuild = makeBuild(oldRun,'old jar',oldFront); json(oldRun+'/report.json',oldBuild);
  const life = () => ({lifecycle:[{event:'started',role:'backend',generation:1,pid:10,at:'2026-01-01T00:00:00Z'},
    {event:'started',role:'worker',generation:1,pid:20,at:'2026-01-01T00:00:01Z'},
    {event:'stopped',generation:1,stopped:[10,20,30],remaining:[],at:'2026-01-01T00:00:02Z'}],
    identities:[10,20,30].map(pid=>({pid,created:1700000000+pid,command:['service']}))});
  const oldFlow = n => ({status:'passed',checks:Array.from({length:n},(_,i)=>({name:'old check '+i,passed:true})),
    build:{report:oldRun+'/report.json',sha256:digest(oldRun+'/report.json'),jar:oldBuild.webJar.path,jarSha256:oldBuild.webJar.sha256},workerRuntime,...life()});
  const r59Run = '.run/r59-audit', files = {};
  for (const f of [...frontend, ...backend, ...runtime, ...workerTests, ...tests]) {
    const target = r59Run+'/source/'+f; write(target,fs.readFileSync(p(f))); files[f]={file:target,sha256:digest(target)};
  }
  json(r59Run+'/source-snapshot.json',files);
  const inputs = {};
  for (const [key,value] of Object.entries({build:oldBuild,workflow:oldFlow(8),hair:oldFlow(5),worker:{status:'passed'},brush:{status:'historical mock'}})) {
    const file = key==='build' ? oldRun+'/report.json' : '.run/old-'+key+'/report.json';
    json(file,value); const snapshot = r59Run+'/receipts/'+key+'.json'; write(snapshot,fs.readFileSync(p(file)));
    inputs[key]={file,sha256:digest(file),snapshot};
  }
  const oldJar = 'releases/r59-web/'+oldBuild.webJar.sha256+'/studio-backend-0.1.0.jar'; write(oldJar,'old jar'); write('releases/older/keep.jar','older');
  const pointer={version:1,databaseVersion:4,jar:oldJar,sha256:oldBuild.webJar.sha256,selectedAt:'2026-01-01T00:00:00Z',sourceReceipt:r59Run+'/report.json'};
  json('releases/current-web-build.json',pointer); write('.run/old-worker/tests.log','passed');
  const r59={status:'passed',selected:true,protectedUnchanged:true,checks:[{name:'baseline',passed:true}],runDir:r59Run,
    selectedBuild:pointer,webJar:{file:oldBuild.webJar.path,sha256:oldBuild.webJar.sha256},frontendInputs:oldFront,inputs,
    sourceSnapshot:{file:r59Run+'/source-snapshot.json',sha256:digest(r59Run+'/source-snapshot.json'),files},
    worker:{runtimeFileHashes:map(runtime),testFileHashes:map(workerTests),evidence:map(['.run/old-worker/tests.log'])}};
  json(r59Run+'/report.json',r59);
  r59.auditReport={file:r59Run+'/report.json',sha256:digest(r59Run+'/report.json')}; json('verification/R59-EVIDENCE.json',r59);
  const supplemental={frozenSelection:{file:'verification/R59-EVIDENCE.json',sha256:digest('verification/R59-EVIDENCE.json')},
    release:{file:oldJar,sha256:oldBuild.webJar.sha256},counts:{sameJarWorkflowGroups:18,sameJarBreakdown:{alpha:8,hair:5,culling:5}}};
  for(const [key,value] of Object.entries({culling:oldFlow(5),faceBrowser:{mock:true},sharedProtectionPixels:{synthetic:true}})) {
    const file='.run/old-'+key+'/report.json'; json(file,value); supplemental[key]={receipt:{file,sha256:digest(file)}};
  }
  json('verification/R59-SUPPLEMENTAL-EVIDENCE.json',supplemental);
  write(frontend[0],'patched assistant'); write(frontend[1],'patched message'); write('frontend/tests/new.test.ts','new test');
  const build=makeBuild(newRun,'new jar',map(frontend)); json(newRun+'/report.json',build);
  const workflowRun='.run/assistant'; write(workflowRun+'/runner.mjs','verifier'); write(workflowRun+'/screenshot.png','pixels');
  const workflow={status:'passed',runDir:workflowRun,limits:[],
    build:{report:newRun+'/report.json',sha256:digest(newRun+'/report.json'),jar:build.webJar.path,jarSha256:build.webJar.sha256},
    protectedBefore:protections,protectedUnchanged:{data:true,'backend/target':true,'frontend/dist':true},
    workerSources:map([runtime[0]]),workerRuntime,modelHashes:{'model.bin':digest(runtime[1])},sourceInputs:map([...frontend,...backend]),
    ...Object.fromEntries(['workerSourcesUnchanged','modelHashesUnchanged','jarUnchanged','buildReportUnchanged','runnerUnchanged','inputSampleUnchanged','sourceInputsUnchanged','productSourcesUnchanged','workerRuntimeUnchanged','workerBytecodeUnchanged'].map(k=>[k,true])),
    productInputs:map([...frontend.filter(p=>p.startsWith('frontend/src/')),...backend]),workerBytecodeBefore:map(['worker/studio_worker/__pycache__/main.pyc']),workerBytecodeAfter:map(['worker/studio_worker/__pycache__/main.pyc']),
    checks:[{name:'fixture workflow check',status:'passed'}],browserCleanup:{stopped:[],remaining:[]},...life(),
    fixtureReferences:[{file:workflowRun+'/runner.mjs',sha256:digest(workflowRun+'/runner.mjs')},{file:workflowRun+'/screenshot.png',sha256:digest(workflowRun+'/screenshot.png')}],fixtureScenarios:true};
  // Deliberately separate fixture schema: this is not a proposed producer success format.
  const fixtureAdapter=r=>({checks:r.checks.map(c=>({...c,passed:c.status==='passed'})),references:r.fixtureReferences,
    browserCleanup:r.browserCleanup,browserCleanupVerified:r.browserCleanup.remaining.length===0,
    scenariosVerified:r.fixtureScenarios,scenarios:{fixtureOnly:true}});
  const names={build:newRun+'/report.json',workflow:workflowRun+'/report.json'};
  const protectedOriginal=map([...official,oldJar,'releases/older/keep.jar','releases/current-web-build.json','verification/R59-EVIDENCE.json','verification/R59-SUPPLEMENTAL-EVIDENCE.json']);
  function save() {json(names.build,build);json(names.workflow,workflow);}
  save();
  function run(extra=[],adapter=fixtureAdapter) {
    save(); const result=auditR60({root,args:[`--build=${names.build}`,`--workflow=${names.workflow}`,...extra],workflowAdapter:adapter});
    for(const [f,h] of Object.entries(protectedOriginal)) assert.equal(digest(f),h,'Audit altered '+f);
    assert.equal(fs.existsSync(p('releases/r60-web')),false,'Check-only copied a release');
    return result.report;
  }
  return {root,p,write,json,digest,map,frontend,backend,runtime,names,build,workflow,run,save,fixtureAdapter};
}

test('default and explicit check-only bind sources and receipts; old18 remain old-JAR, quality false',t=>{
  const f=fixture(t);
  for(const flags of [[],['--check-only']]) {
    const r=f.run(flags); assert.equal(r.status,'passed',r.error); assert.equal(r.selected,false);
    assert.deepEqual(r.patch.changed.sort(),[f.frontend[0],f.frontend[1]].sort()); assert.deepEqual(r.patch.addedTests,['frontend/tests/new.test.ts']);
    assert.equal(r.inheritedWorkflows.groups,18);assert.equal(r.inheritedWorkflows.rerunOnCandidate,false);assert.equal(r.inheritedWorkflows.candidateWorkflowGroupsClaimed,0);
    assert.equal(r.hairQualityAccepted,false);assert.equal(r.inheritedWorkflows.hairQualityAccepted,false);
    assert.notEqual(r.inheritedWorkflows.jar.sha256,r.webJar.sha256);
    for(const ref of Object.values(r.inputs)) assert.equal(f.digest(ref.snapshot),ref.sha256);
    for(const ref of Object.values(r.sourceSnapshot.files)) assert.equal(f.digest(ref.file),ref.sha256);
    const evidence=JSON.parse(fs.readFileSync(f.p('verification/R60-EVIDENCE.json')));
    assert.equal(f.digest(evidence.auditReport.file),evidence.auditReport.sha256);
  }
});
const rejects=[
  ['wrong workflow JAR',f=>{f.workflow.build.jarSha256='a'.repeat(64);},/different JAR/],
  ['wrong build receipt',f=>{f.workflow.build.sha256='a'.repeat(64);},/different build/],
  ['candidate JAR changed',f=>f.write(f.build.webJar.path,'tampered'),/candidate JAR: hash mismatch/],
  ['unauthorized source change',f=>f.write('frontend/src/main.ts','changed'),/Unauthorized frontend/],
  ['unauthorized src addition',f=>f.write('frontend/src/extra.ts','extra'),/file set/],
  ['unauthorized src deletion',f=>fs.unlinkSync(f.p('frontend/src/main.ts')),/file set/],
  ['allowed file cannot be deleted',f=>fs.unlinkSync(f.p(f.frontend[0])),/file set/],
  ['config changed',f=>f.write('frontend/vite.config.ts','changed'),/Unauthorized frontend/],
  ['config added',f=>f.write('frontend/extra.config.ts','extra'),/file set/],
  ['config deleted',f=>fs.unlinkSync(f.p('frontend/package-lock.json')),/file set/],
  ['nested config added',f=>f.write('frontend/config/extra.json','extra'),/file set/],
  ['public added',f=>f.write('frontend/public/extra.txt','extra'),/file set/],
  ['build inventory omits config',f=>{delete f.build.frontendInputs['frontend/vite.config.ts'];},/Build frontend inventory/],
  ['build inventory omits src',f=>{delete f.build.frontendInputs[f.frontend[0]];},/Build frontend inventory/],
  ['backend changed',f=>f.write('backend/src/main/App.java','changed'),/Backend product/],
  ['backend added',f=>f.write('backend/src/main/Extra.java','extra'),/Backend product/],
  ['backend deleted',f=>fs.unlinkSync(f.p('backend/src/main/App.java')),/Backend product/],
  ['backend POM drift',f=>f.write('backend/pom.xml','changed'),/POM drift/],
  ['migration added',f=>f.write('database/migrations/002.sql','extra'),/current migrations/],
  ['Worker source changed',f=>f.write(f.runtime[0],'changed'),/Worker runtime/],
  ['Worker source added',f=>f.write('worker/studio_worker/extra.py','extra'),/Worker runtime/],
  ['Worker source deleted',f=>fs.unlinkSync(f.p(f.runtime[0])),/Incomplete worker/],
  ['Worker requirement drift',f=>f.write('worker/requirements.txt','changed'),/Worker runtime/],
  ['model drift',f=>f.write(f.runtime[1],'changed'),/Worker runtime/],
  ['model added',f=>f.write('worker/models/extra.bin','extra'),/Worker runtime/],
  ['old frontend test deleted',f=>fs.unlinkSync(f.p('frontend/tests/old.test.ts')),/old test deleted/],
  ['running build',f=>{f.build.status='running';},/status must be passed/],
  ['failed actual build',f=>{f.build.exitStatus=1;},/successful exit/],
  ['failed Maven log',f=>f.write(f.build.runDir+'/maven.log','BUILD FAILURE'),/no Maven success/],
  ['failed workflow',f=>{f.workflow.status='failed';},/status must be passed/],
  ['failed actual check',f=>{f.workflow.checks[0].status='failed';},/every actual check/],
  ['empty actual checks',f=>{f.workflow.checks=[];},/missing checks/],
  ['missing source binding',f=>{delete f.workflow.sourceInputs;},/sourceInputs/],
  ['wrong source hash',f=>{f.workflow.sourceInputs[f.frontend[0]]='a'.repeat(64);},/source binding/],
  ['cleanup lifecycle open',f=>{f.workflow.lifecycle.pop();},/lifecycle not closed/],
  ['remaining service',f=>{f.workflow.lifecycle[2].remaining=[20];},/failed service cleanup/],
  ['missing child cleanup',f=>{f.workflow.lifecycle[2].stopped=[10,20];},/identity lacks cleanup/],
  ['remaining browser',f=>{f.workflow.browserCleanup.remaining=[999];},/browser cleanup/],
  ['cleanup error overrides passed',f=>{f.workflow.cleanupError='busy';},/failure evidence/],
  ['page error overrides passed',f=>{f.workflow.pageErrors=['error'];},/failure evidence/],
  ['incomplete scenarios',f=>{f.workflow.fixtureScenarios=false;},/scenario evidence/],
  ['Python interpreter drift',f=>f.write('.venv/Scripts/python.exe','changed'),/Python runtime: hash mismatch/],
  ['official build preservation false',f=>{f.build.officialDataUnchanged=false;},/official protection/],
  ['workflow protection false',f=>{f.workflow.protectedUnchanged.data=false;},/protection unconfirmed/],
];
for(const [name,mutate,pattern] of rejects) test(name,t=>{
  const f=fixture(t);mutate(f);const r=f.run(['--check-only']);assert.equal(r.status,'failed',r.error);assert.equal(r.selected,false);assert.match(r.error,pattern);
});

test('native adapter rejects fixture-only schema; never invent a success field',t=>{
  const f=fixture(t);const r=f.run([],adaptAssistantWorkflow);assert.equal(r.status,'failed');assert.match(r.error,/R60 assistant schema/);
});
test('snapshot baseline tampering is detected',t=>{
  const f=fixture(t);f.write('.run/r59-audit/source/frontend/src/main.ts','tampered');const r=f.run();assert.equal(r.status,'failed');assert.match(r.error,/R59 frozen source: hash mismatch/);
});
test('frozen build source tampering is detected',t=>{
  const f=fixture(t);f.write(f.build.runDir+'/source/backend/src/main/App.java','tampered');const r=f.run();assert.equal(r.status,'failed');assert.match(r.error,/build frozen inputs: hash mismatch/);
});
test('source or protected directory changing during audit aborts even with passing adapter',t=>{
  for(const [name,data] of [['frontend/src/late.ts','extra'],['worker/studio_worker/__pycache__/late.pyc','cache']]) {
    const f=fixture(t);const r=f.run([],raw=>{f.write(name,data);return f.fixtureAdapter(raw);});assert.equal(r.status,'failed');assert.match(r.error,/Source inventory changed/);
  }
});
test('does not discover unrelated .run and rejects nested .run inventory traversal',t=>{
  const f=fixture(t);f.write('.run/poison/report.json','invalid json');assert.equal(f.run().status,'passed');
  f.write('frontend/src/.run/poison','invalid');assert.match(f.run().error,/Recursive .run/);
});
test('symlink/junction receipt paths are refused',t=>{
  const f=fixture(t);fs.symlinkSync(f.p(f.build.runDir),f.p('.run/linked'),process.platform==='win32'?'junction':'dir');
  f.names.build='.run/linked/report.json';assert.match(f.run().error,/Linked or special/);
});
test('R59/R60 writer locks preserve existing R60 evidence and pointer',t=>{
  for(const name of ['.run/r59-selector.lock','.run/r60-selector.lock']) {
    const f=fixture(t);f.write(name,'other owner');f.json('verification/R60-EVIDENCE.json',{owner:'other'});
    assert.equal(f.run().status,'failed');assert.equal(fs.readFileSync(f.p(name),'utf8'),'other owner');
    assert.deepEqual(JSON.parse(fs.readFileSync(f.p('verification/R60-EVIDENCE.json'))),{owner:'other'});
  }
});
test('unknown/duplicate/conflicting modes fail before any evidence write',t=>{
  const f=fixture(t);
  for(const flags of [['--publish'],['--check-only','--check-only'],['--build=x'],['--select','--check-only']]) {
    assert.throws(()=>f.run(flags),/Unknown|Duplicate|Mutually/);assert.equal(fs.existsSync(f.p('verification/R60-EVIDENCE.json')),false);
  }
});
test('CLI defaults to check-only and cannot accept a schema-bypass flag',t=>{
  const f=fixture(t);f.write('scripts/select-r60-web-build.mjs',fs.readFileSync(new URL('../select-r60-web-build.mjs',import.meta.url)));
  const result=spawnSync(process.execPath,['scripts/select-r60-web-build.mjs',`--build=${f.names.build}`,`--workflow=${f.names.workflow}`],{cwd:f.root,encoding:'utf8',windowsHide:true,timeout:30000});
  assert.ifError(result.error);assert.equal(result.status,1);const out=JSON.parse(result.stdout);assert.equal(out.mode,'check-only');assert.equal(out.selected,false);assert.match(out.error,/R60 assistant schema/);
});
test('atomic replacement writes/fsyncs temp and renames without removing existing target',t=>{
  const f=fixture(t),target=f.p('atomic.json');f.write('atomic.json','old');const events=[];
  const io={...fs,fsyncSync(fd){events.push('fsync');fs.fsyncSync(fd);},renameSync(a,b){assert.equal(fs.readFileSync(b,'utf8'),'old');events.push('rename');fs.renameSync(a,b);},unlinkSync(file){assert.notEqual(file,target);fs.unlinkSync(file);}};
  atomicReplace(target,Buffer.from('new'),{expected:Buffer.from('old'),io});assert.equal(fs.readFileSync(target,'utf8'),'new');assert.deepEqual(events,['fsync','rename']);
});
test('atomic rename failure leaves pointer bytes and removes temporary file',t=>{
  const f=fixture(t);f.write('atomic.json','old');
  assert.throws(()=>atomicReplace(f.p('atomic.json'),Buffer.from('new'),{expected:Buffer.from('old'),io:{...fs,renameSync(){throw new Error('rename failure');}}}),/rename failure/);
  assert.equal(fs.readFileSync(f.p('atomic.json'),'utf8'),'old');assert.equal(fs.readdirSync(f.root).filter(x=>x.endsWith('.tmp')).length,0);
});
test('atomic fsync failure preserves pointer bytes',t=>{
  const f=fixture(t);f.write('atomic.json','old');assert.throws(()=>atomicReplace(f.p('atomic.json'),Buffer.from('new'),{io:{...fs,fsyncSync(){throw new Error('disk failure');}}}),/disk failure/);
  assert.equal(fs.readFileSync(f.p('atomic.json'),'utf8'),'old');assert.equal(fs.readdirSync(f.root).filter(x=>x.endsWith('.tmp')).length,0);
});
test('atomic concurrent writer protection and rollback ownership',t=>{
  const f=fixture(t),target=f.p('atomic.json');f.write('atomic.json','old');
  assert.throws(()=>atomicReplace(target,Buffer.from('ours'),{expected:Buffer.from('old'),io:{...fs,fsyncSync(fd){fs.fsyncSync(fd);fs.writeFileSync(target,'other');}}}),/changed concurrently/);
  assert.equal(fs.readFileSync(target,'utf8'),'other');
  assert.throws(()=>atomicReplace(target,Buffer.from('old'),{expected:Buffer.from('ours')}),/changed concurrently/);
  atomicReplace(target,Buffer.from('ours'),{expected:Buffer.from('other')});atomicReplace(target,Buffer.from('old'),{expected:Buffer.from('ours')});
  assert.equal(fs.readFileSync(target,'utf8'),'old');
});

// Producer-native fixture, intentionally including unequal encoded files and equal RGBA.
// No production receipts or UI are needed to run these tests.
function nativeWorkflow(f) {
  const r=f.workflow, at='2026-01-01T00:00:00Z';
  const ref=(name,content=name)=>{const file=r.runDir+'/'+name;f.write(file,content);return {file,sha256:f.digest(file)};};
  f.write('scripts/verify-r60-assistant-error-ui.mjs','fixture producer');ref('runner.mjs','fixture producer');
  r.runner={file:'scripts/verify-r60-assistant-error-ui.mjs',sha256:f.digest('scripts/verify-r60-assistant-error-ui.mjs')};
  const source=ref('licensed.jpg'),manifest=ref('manifest.json');
  r.sources=[{...source,license:'fixture license',author:'fixture author',sourceUrl:'fixture:source',manifest:manifest.file,manifestSha256:manifest.sha256}];
  r.screenshots=[ref('screen.png')];r.records=[];r.checks=[];r.startedAt=at;r.finishedAt='2026-01-01T00:00:10Z';
  r.isolation={data:r.runDir+'/data',headless:true,windowsHide:true,noRecursiveRunDiscovery:true};
  const identity=pid=>({pid,created:1700000000+pid,parent:1,command:['fixture-service']});
  r.identities=[10,20,30,40].map(identity);r.lifecycle=[];
  for(const [g,b,w] of [[1,10,20],[2,30,40]]) r.lifecycle.push(
    {event:'started',role:'backend',generation:g,pid:b,at},
    {event:'started',role:'worker',generation:g,pid:w,at},
    {event:'ready',generation:g,backendPid:b,jarSha256:r.build.jarSha256,workerOnline:true,workerConfigured:true,at},
    {event:'stopped',generation:g,stopped:[identity(b)],alreadyExited:[identity(w)],remaining:[],at});
  r.browserIdentities=[identity(50),identity(60)];
  r.browserCleanup={stopped:[],alreadyExited:structuredClone(r.browserIdentities),remaining:[]};
  r.injectionCounts={studio:1,creative:1,total:2};r.injectionScopeVerified=true;
  r.injectedFailures=[];r.candidateCreates=[];r.modes=[];r.preservation=[];r.pageErrors=[];
  const check=(name,result)=>r.checks.push({name,passed:true,at,result});
  check('candidate build, product sources, Worker and licensed input are hash-bound',{bound:true});
  check('one existing licensed small JPEG imports through actual candidate JAR and Worker',{photoId:'photo'});
  function pixels(left,right) {return {candidateFile:left.file,appliedFile:right.file,fileSha256:[left.sha256,right.sha256],fileBytesEqual:left.sha256===right.sha256,
    decoder:'Pillow RGBA, no resize or tolerance',sizes:[[4,4],[4,4]],pixelSha256:[hash('rgba'),hash('rgba')],pixelsEqual:true,differentChannels:0,
    icc:{lengths:[128,128],sha256:[hash('icc-a'),hash('icc-b')],differentByteOffsets:[35],creationDates:[[2026,1,1,0,0,0],[2026,1,1,0,0,1]],equalExceptCreationDate:true}};}
  for(const mode of ['studio','creative']) {
    const recipe={exposure:1},ticket=jobId=>({jobId,revisionId:'revision',draftHash:'draft-'+mode,renderKey:'render-'+mode,previewQuality:'EXACT'});
    const request={basisRevisionId:'revision',draftHash:'draft-'+mode,renderKey:'render-'+mode,previewQuality:'EXACT',recipe};
    const candidate=label=>({mode,label,ticket:ticket(mode+'-'+label),request,httpStatus:202,ifMatch:'"1"'});
    const failed=candidate('failed'),real=candidate('real');r.candidateCreates.push(failed,real);
    const artifact={...ref(mode+'-candidate.png'),jobId:real.ticket.jobId,revisionId:'revision',photoId:'photo',request};
    const appliedTicket=ticket(mode+'-applied'),appliedArtifact={...ref(mode+'-applied.png'),jobId:appliedTicket.jobId,revisionId:'revision',photoId:'photo',request};
    r.records.push(artifact,appliedArtifact);
    const baselineArtifact=ref(mode+'-baseline.png'),restored=ref(mode+'-restored.png');
    const m={mode,applyCount:1,undoCount:1,failedCandidate:failed,realCandidate:real,actualFirstJob:{id:failed.ticket.jobId,photoId:'photo',state:'SUCCEEDED'},
      artifact,appliedTicket,appliedArtifact,appliedDraft:{recipe,draftHash:real.ticket.draftHash},baselineArtifact,
      errorText:'系统字体（微软雅黑）缺失或无法读取；关闭文字图层；修复系统字体后重试；候选未写入草稿；处理后请重新生成',
      pixelComparison:pixels(artifact,appliedArtifact),undoPixelComparison:pixels(baselineArtifact,restored)};
    r.modes.push(m);
    r.injectedFailures.push({mode,kind:'HTTP_RESPONSE_FAULT_INJECTION',method:'GET',path:'/api/v1/jobs/'+failed.ticket.jobId,httpStatus:200,
      jobId:failed.ticket.jobId,realBackendState:'SUCCEEDED',injectedState:'FAILED',errorCode:'SYSTEM_FONT_UNAVAILABLE',
      identity:{photoId:'photo',revisionId:'revision',draftHash:failed.ticket.draftHash,renderKey:failed.ticket.renderKey}});
    r.preservation.push(...[mode+' injected failure',mode+' real candidate ready'].map(phase=>({phase,unchanged:true})));
    check(mode+': candidate-only HTTP FAILED error has Chinese recovery guidance without mutations',{jobId:failed.ticket.jobId,injectedHTTPResponses:1,applyDisabled:true,unchanged:true});
    check(mode+': removing HTTP injection produces a new real Worker candidate',{jobId:real.ticket.jobId,sha256:artifact.sha256,identityMatched:true,draftUnchanged:true,previewQuality:'EXACT'});
    check(mode+': one confirmation applies whole recipe and one undo restores it',{applyCount:1,undoCount:1,wholeRecipeApplied:true,appliedImageSha256:appliedArtifact.sha256,
      pixelComparison:m.pixelComparison,baselineRestored:true,formalUnchanged:true,undoDisabledAfterSingleUndo:true});
  }
  r.atomicBackend={status:409,unchanged:true,before:{job:10,edit_revision:1},after:{job:10,edit_revision:1}};
  check('backend stale preview rejection atomically creates neither job nor revision',r.atomicBackend);
  check('one redo and one explicit save creates exactly one formal revision',{revisionId:'saved',revisionDelta:1,versionDelta:1,saveCount:1,redoCount:1});
  check('same candidate JAR restart preserves only the deliberately saved assistant revision',{sameJarSha256:r.build.jarSha256,formalUnchanged:true,cleanDraft:true});
  check('bounded scope and exact injection/mutation totals',{candidateCreates:4,injectedFailures:2,modes:2,applies:2,undos:2,redoes:1,saves:1,restarts:1});
  r.network=[{event:'mutation',phase:'save-once',method:'POST',path:'/api/v1/photos/photo/revisions'}];
  return r;
}

test('native workflow passes full check-only gate with unequal file hashes, equal RGBA and naturally exited browsers',t=>{
  const f=fixture(t),w=nativeWorkflow(f);
  for(const m of w.modes){assert.notEqual(m.artifact.sha256,m.appliedArtifact.sha256);assert.equal(m.pixelComparison.fileBytesEqual,false);}
  const report=f.run([],adaptAssistantWorkflow);assert.equal(report.status,'passed',report.error);
  assert.equal(report.workflow.checks.length,12);assert.equal(report.selected,false);
});
const nativeRejects=[
  ['missing native check',r=>r.checks.pop(),/scenario check set/],
  ['failed native check',r=>{r.checks[0].passed=false;},/every native check/],
  ['duplicate mode',r=>{r.modes[1].mode='studio';},/distinct modes/],
  ['wrong fault injection kind',r=>{r.injectedFailures[0].kind='MACHINE_FONT_FAILURE';},/HTTP injection/],
  ['wrong injected job identity',r=>{r.injectedFailures[0].identity.photoId='other';},/candidate identity/],
  ['injected backend error persisted',r=>{r.modes[0].actualFirstJob.errorCode='SYSTEM_FONT_UNAVAILABLE';},/persisted/],
  ['browser missing natural exit',r=>r.browserCleanup.alreadyExited.pop(),/lacks stopped/],
  ['browser PID reused',r=>{r.browserCleanup.alreadyExited[0].created++;},/lacks stopped/],
  ['browser remaining',r=>r.browserCleanup.remaining.push(r.browserIdentities[0]),/remaining browsers/],
  ['numeric native cleanup',r=>{r.lifecycle[3].stopped=[10];},/full identities/],
  ['wrong applied job',r=>{r.modes[0].appliedTicket.jobId='other';},/applied ticket/],
  ['wrong applied quality',r=>{r.modes[0].appliedTicket.previewQuality='FAST';},/applied ticket/],
  ['different decoded pixels',r=>{r.modes[0].pixelComparison.pixelsEqual=false;},/decoded pixel/],
  ['pixel hash mismatch',r=>{r.modes[0].pixelComparison.pixelSha256[1]=hash('different');},/decoded pixel/],
  ['nonzero pixel channels',r=>{r.modes[0].pixelComparison.differentChannels=1;},/decoded pixel/],
  ['ICC profile changed beyond date',r=>{r.modes[0].pixelComparison.icc.differentByteOffsets=[40];},/ICC/],
  ['undo failed pixel restore',r=>{r.modes[0].undoPixelComparison.pixelsEqual=false;},/decoded pixel/],
  ['incorrect file hash binding',r=>{r.modes[0].pixelComparison.fileSha256[1]=hash('other');},/decoded pixel/],
  ['out of scope network mutation',r=>r.network.push({event:'mutation',phase:'candidate',method:'DELETE',path:'/api/v1/photos/photo'}),/out-of-scope/],
  ['extra save',r=>r.network.push({...r.network[0]}),/save count/],
  ['stale request creates job',r=>{r.atomicBackend.after.job++;},/not atomic/],
];
for(const [name,mutate,expected] of nativeRejects) test('native rejects '+name,t=>{
  const f=fixture(t),w=nativeWorkflow(f);mutate(w);assert.throws(()=>adaptAssistantWorkflow(w),expected);
});
test('native evidence file tampering and process generation cleanup fail full gate',t=>{
  for(const kind of ['artifact','service']) {
    const f=fixture(t),w=nativeWorkflow(f);
    if(kind==='artifact') f.write(w.modes[0].appliedArtifact.file,'tampered');
    else w.lifecycle[3].alreadyExited[0].created++;
    const r=f.run([],adaptAssistantWorkflow);assert.equal(r.status,'failed');assert.match(r.error,kind==='artifact'?/workflow evidence: hash mismatch/:/cleanup process identity mismatch/);
  }
});
