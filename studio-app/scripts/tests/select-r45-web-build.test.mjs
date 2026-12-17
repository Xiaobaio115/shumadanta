// Run: node --test scripts/tests/select-r45-web-build.test.mjs
// Every selector execution uses a disposable project under os.tmpdir(). No services,
// browser, desktop or real project selection; runtime functions only see fixture paths.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const selectorName = 'scripts/select-r45-web-build.mjs';
const selectorSource = fs.readFileSync(path.join(project, selectorName), 'utf8');
const runtimeSource = fs.readFileSync(path.join(project, 'scripts/runtime-build.mjs'), 'utf8');
const environmentSource = fs.readFileSync(path.join(project, 'scripts/environment.mjs'), 'utf8');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const withoutImports = source => source.replace(/^import .+;\r?\n/gm, '');
const keyboard = [
  {name:'K01 Tab reaches labelled whole-mask handle and one-pixel movement has one undo', result:{dx:1/800, displayPixelStep:1, allContoursAligned:true, oneUndo:true}},
  {name:'K02 focused interior vertex uses one-pixel arrows and ten-pixel Shift arrows', result:{vertex:0, pixelSteps:[1,10], exteriorUnchanged:true}},
  {name:'K03 invalid interior-vertex crossing is announced without a history entry', result:{acceptedBeforeRejection:4, repeatedInvalidUnchanged:true, invalidAddsNoHistory:true}},
  {name:'K04 whole-mask boundary clamp does not add no-op undo entries', result:{clampedAt:27, noOpAddsNoHistory:true}},
  {name:'K05 modified and composing arrows cannot move masks or switch photos', result:{guardedArrowVariants:4, inputIsolated:true}}
];
const expectedUiIds = [...Array.from({length:7}, (_, i) => 'U0' + (i + 1)), ...keyboard.map(c => c.name.slice(0,3))];
const protectedNames = ['data/official.txt','backend/target/old.jar','frontend/dist/old.js'];

function fixture(t, {previous = true} = {}) {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, 'r45-selector-test-'));
  t.after(() => {
    const resolved = fs.realpathSync(root);
    assert.equal(path.dirname(resolved), temp);
    assert.ok(path.basename(resolved).startsWith('r45-selector-test-'));
    fs.rmSync(resolved, {recursive:true, force:true});
  });
  const file = name => path.join(root, name);
  const write = (name, bytes) => { fs.mkdirSync(path.dirname(file(name)), {recursive:true}); fs.writeFileSync(file(name), bytes); };
  const json = (name, value) => write(name, JSON.stringify(value, null, 2) + '\n');
  const digest = name => hash(fs.readFileSync(file(name)));
  const manifest = names => Object.fromEntries(names.map(name => [name,digest(name)]));
  const run = '.run/full-web';
  const fullPath = run + '/report.json';
  const httpPath = '.run/r44-selection-holes-api-fixture/report.json';
  const uiPath = '.run/r45-selection-keyboard-ui-fixture/report.json';
  write(selectorName, selectorSource);
  write('scripts/runtime-build.mjs', runtimeSource);
  write('scripts/environment.mjs', environmentSource);
  for (const name of protectedNames) write(name, 'protected:' + name);
  const backendNames = ['backend/src/main/App.java','backend/src/test/AppTest.java','database/migrations/001.sql','contracts/fixtures/recipe.json','backend/pom.xml'];
  for (const name of backendNames) write(name, 'source:' + name);
  write('backend/src/main/resources/static/legacy.js','live static excluded');
  const frontendNames = ['frontend/src/main.ts','frontend/public/icon.svg'];
  for (const name of frontendNames) write(name, 'frontend:' + name);
  const frozenNames = backendNames.map(name => {
    const target = run + '/source/' + (name === 'backend/pom.xml' ? 'backend/pom.original.xml' : name);
    write(target, fs.readFileSync(file(name)));
    return target;
  });
  for (const name of ['backend/pom.xml','backend/src/main/resources/static/bundle.js']) {
    const target = run + '/source/' + name;
    write(target, 'generated:' + name); frozenNames.push(target);
  }
  const workerSources = ['worker/studio_worker/main.py'];
  const workerBytecode = ['worker/studio_worker/__pycache__/main.pyc'];
  for (const name of [...workerSources, ...workerBytecode]) write(name, 'worker:' + name);
  const jar = run + '/build/studio-backend-0.1.0.jar';
  write(jar, 'fixture JAR: never executed');
  const jarHash = digest(jar);
  const destination = 'releases/r45-web/' + jarHash.slice(0,16) + '/studio-backend-0.1.0.jar';
  const suite = run + '/TEST-App.xml';
  write(suite, '<testsuite tests="2" failures="0" errors="0" skipped="0"></testsuite>');
  const totals = {tests:2, failures:0, errors:0, skipped:0};
  const build = {status:'passed', runDir:run, exitStatus:0, inputs:manifest(frozenNames), frontendInputs:manifest(frontendNames),
    sourceCopyUnchanged:true, frontendInputsUnchanged:true, protectedBuildsUnchanged:true, officialDataUnchanged:true,
    webJar:{path:jar,sha256:jarHash}, totals, suites:[{file:suite,sha256:digest(suite),...totals}],
    protectedBefore:{'backend/target':manifest(['backend/target/old.jar']), 'frontend/dist':manifest(['frontend/dist/old.js'])},
    officialDataBefore:manifest(['data/official.txt'])};
  json(run + '/frontend-tests.json', {success:true,numTotalTests:3,numPassedTests:3,numFailedTests:0,numPendingTests:0,numTodoTests:0});
  json(fullPath, build);
  const protection = {'data':true,'backend/target':true,'frontend/dist':true};
  const http = {status:'passed',runDir:path.posix.dirname(httpPath),scope:'R44 selection holes HTTP',
    build:{report:fullPath,reportSha256:digest(fullPath),jar,jarSha256:jarHash},
    checks:Array.from({length:8}, (_, i) => ({name:'H0' + (i+1) + ' HTTP fixture',passed:true})),
    portReleased:true, protectedUnchanged:{...protection, 'worker/studio_worker':true},
    protectedBefore:{'worker/studio_worker':manifest([...workerSources,...workerBytecode])}};
  const ui = {status:'passed',runDir:path.posix.dirname(uiPath),scope:'Real packaged UI: R45 polygon keyboard precision, plus R44 holes',
    limits:['Headless Edge; no visible browser or desktop application'],pageErrors:[],
    build:{report:fullPath,sha256:digest(fullPath),jar,jarSha256:jarHash},
    checks:[...Array.from({length:7}, (_, i) => ({name:'U0' + (i+1) + ' UI fixture',passed:true})),...keyboard.map(c => ({...clone(c),passed:true}))],
    portReleased:true,selectedBuildUnchanged:true,protectedUnchanged:protection,
    workerSources:manifest(workerSources),workerBytecodeBefore:manifest(workerBytecode),workerBytecodeAfter:manifest(workerBytecode),
    workerSourcesUnchanged:true,workerBytecodeUnchanged:true};
  const pointer = 'releases/current-web-build.json', oldJar = 'releases/r44-web/previous/studio-backend-0.1.0.jar';
  write(oldJar,'old selected R44 fixture');
  if (previous) json(pointer, {version:1,databaseVersion:4,jar:oldJar,sha256:digest(oldJar),selectedAt:'old',sourceReceipt:'old fixture'});
  const originalPointer = previous ? fs.readFileSync(file(pointer)) : null;
  const protectedHashes = manifest([...protectedNames,oldJar]);
  const save = () => { json(fullPath,build); if(Object.hasOwn(http.build,'reportSha256')) http.build.reportSha256=digest(fullPath); if(Object.hasOwn(ui.build,'sha256')) ui.build.sha256=digest(fullPath); json(httpPath,http); json(uiPath,ui); };
  save();
  const f = {root,file,write,json,digest,manifest,build,http,ui,fullPath,httpPath,uiPath,run,jar,jarHash,destination,suite,pointer,oldJar,originalPointer,save,
    args:[fullPath,httpPath,uiPath], selectCalls:0, resolveCalls:0, protectedHashes};
  f.assertPointer = () => {
    if (originalPointer === null) assert.equal(fs.existsSync(file(pointer)),false);
    else assert.deepEqual(fs.readFileSync(file(pointer)),originalPointer);
  };
  f.assertProtected = () => assert.deepEqual(manifest(Object.keys(protectedHashes)),protectedHashes);
  return f;
}

function execute(f, hooks = {}) {
  // Evaluate the real sources with an explicitly injected temporary project root.
  // No importing environment.mjs, spawning Node children or invoking project CLI.
  const runtime = vm.runInNewContext(withoutImports(runtimeSource).replace(/^export /gm,'') + '\n({resolveRuntimeBuild,selectWebBuild});',
    {fs,path,createHash,root:f.root}, {filename:'fixture/runtime-build.mjs'});
  const messages = [];
  const fakeProcess = {argv:['node',selectorName,...f.args],exitCode:0};
  const testFs = new Proxy(fs, {get(target, key) {
    if (key === 'copyFileSync' && hooks.afterCopy) return (...args) => { const result = target.copyFileSync(...args); hooks.afterCopy(f); return result; };
    return target[key];
  }});
  vm.runInNewContext(withoutImports(selectorSource), {
    fs:testFs,path,createHash,randomUUID,root:f.root,Buffer,process:fakeProcess,
    console:{log:message=>messages.push(message),error:message=>messages.push(message)},
    selectWebBuild:(jar, options) => {
      assert.equal(options.projectRoot,f.root);
      assert.equal(jar,f.file(f.destination));
      f.selectCalls++;
      const selected = runtime.selectWebBuild(jar,options);
      hooks.afterSelect?.(f,selected);
      return selected;
    },
    resolveRuntimeBuild:options => {
      assert.equal(options.projectRoot,f.root);
      f.resolveCalls++;
      if (f.selectCalls) hooks.afterResolve?.(f);
      return runtime.resolveRuntimeBuild(options);
    }
  }, {filename:selectorName, timeout:15000});
  const runs = fs.readdirSync(f.file('.run')).filter(name => name.startsWith('r45-web-release-'));
  assert.ok(runs.length <= 1);
  return {code:fakeProcess.exitCode, messages, report:runs.length ? JSON.parse(fs.readFileSync(f.file('.run/' + runs[0] + '/report.json'))) : null};
}
function reject(t, mutate, expected, hooks) {
  const f = fixture(t);
  mutate(f); f.save();
  const result = execute(f,hooks);
  assert.equal(result.code,1,result.report.error ?? 'Unexpected selector acceptance');
  assert.equal(result.report.status,'failed');
  assert.match(result.report.error,expected);
  assert.equal(f.selectCalls,0);
  assert.equal(result.report.selected,false);
  f.assertPointer(); f.assertProtected();
  return {f,...result};
}

test('valid R45 12/12 + R44 HTTP 8/8 selects only the temporary r45-web SHA16 artifact', t => {
  const f = fixture(t);
  const {code,report} = execute(f);
  assert.equal(code,0,report.error);
  assert.equal(report.status,'passed'); assert.equal(f.selectCalls,1);
  assert.equal(report.target.path,f.destination); assert.equal(report.target.copied,true);
  assert.deepEqual(report.ui.checkIds,expectedUiIds); assert.equal(report.ui.checks,12);
  assert.deepEqual(report.http.checkIds,Array.from({length:8},(_,i)=>'H0'+(i+1)));
  assert.equal(report.http.checks,8); assert.equal(report.sourceMatch.matched,true);
  assert.deepEqual(report.backendTests,f.build.totals); assert.equal(report.frontendTests.total,3);
  assert.deepEqual(report.revalidations.map(r=>[r.stage,r.passed]),[['before-copy',true],['before-select',true],['after-select',true]]);
  assert.equal(report.workerSourcesUnchanged,true); assert.equal(report.workerBytecodeUnchanged,true);
  assert.equal(f.digest(f.destination),f.jarHash); f.assertProtected();
  const pointer = JSON.parse(fs.readFileSync(f.file(f.pointer)));
  assert.equal(pointer.jar,f.destination); assert.equal(pointer.sourceReceipt,report.runDir+'/report.json');
  assert.deepEqual(fs.readFileSync(f.file(report.previousPointer.backup)),f.originalPointer);
});

test('matching explicit ids, shuffled check order, and sha256/reportSha256 aliases are accepted', t => {
  const f=fixture(t);
  for(const receipt of [f.http,f.ui]) for(const c of receipt.checks) c.id=c.name.slice(0,3);
  f.ui.checks.reverse(); f.http.build.sha256=f.http.build.reportSha256; f.save();
  const {code,report}=execute(f); assert.equal(code,0,report.error); f.assertProtected();
});

test('an identical existing temporary release JAR is reused without overwrite', t => {
  const f=fixture(t); f.write(f.destination,fs.readFileSync(f.file(f.jar)));
  const {code,report}=execute(f); assert.equal(code,0,report.error);
  assert.equal(report.target.reused,true); assert.equal(report.target.copied,false); f.assertProtected();
});

for (const key of ['K01','K02','K03','K04','K05']) {
  const row = f => f.ui.checks.find(c=>c.name.startsWith(key+' '));
  test('rejects missing '+key, t => reject(t,f=>{f.ui.checks=f.ui.checks.filter(c=>!c.name.startsWith(key+' '));},/requires exactly 12\/12/));
  test('rejects legacy U evidence disguised as '+key+' by id', t => reject(t,f=>Object.assign(row(f),{id:key,name:'U01 copied legacy check',result:{}}),/conflicting check identity/));
  test('rejects '+key+' prefix attached to a legacy name', t => reject(t,f=>{row(f).name=key+' UI imports image';},/not the R45 keyboard check/));
  test('rejects '+key+' without keyboard result', t => reject(t,f=>{delete row(f).result;},/keyboard result evidence/));
  test('rejects '+key+' with a copied legacy result', t => reject(t,f=>{row(f).result={savedRevision:'old',allContoursAligned:true};},/keyboard result evidence/));
  test('rejects '+key+' with only an id and no name', t => reject(t,f=>{const c=row(f);c.id=key;delete c.name;},/not the R45 keyboard check/));
  test('rejects failed '+key+' despite passed status', t => reject(t,f=>Object.assign(row(f),{passed:false,status:'passed'}),/did not pass/));
}

const badResults = [
  ['K01','dx',0],['K01','dx','0.01'],['K01','displayPixelStep',10],['K01','allContoursAligned',false],['K01','oneUndo',false],
  ['K02','vertex',-1],['K02','pixelSteps',[1,1]],['K02','pixelSteps',[1,10,100]],['K02','exteriorUnchanged',false],
  ['K03','acceptedBeforeRejection',0],['K03','acceptedBeforeRejection',50],['K03','repeatedInvalidUnchanged',false],['K03','invalidAddsNoHistory',false],
  ['K04','clampedAt',0],['K04','clampedAt',120],['K04','noOpAddsNoHistory',false],
  ['K05','guardedArrowVariants',3],['K05','inputIsolated',false]
];
for(const [key,field,value] of badResults) test('rejects invalid '+key+'.'+field+'='+JSON.stringify(value),t=>reject(t,f=>{f.ui.checks.find(c=>c.name.startsWith(key+' ')).result[field]=value;},/keyboard result evidence/));

const badCoverage = [
  ['R44 UI 7/7',f=>{f.ui.checks=f.ui.checks.slice(0,7);f.ui.runDir='.run/r44-selection-holes-ui-old';f.ui.scope='R44 UI';},/requires exactly 12\/12/],
  ['R44 identity even when padded to 12',f=>{f.ui.runDir='.run/r44-selection-holes-ui-old';f.ui.scope='R44 UI';},/R45 keyboard UI receipt/],
  ['R44 scope copied into an R45 folder',f=>{f.ui.scope='R44 selection holes UI';},/R45 keyboard UI receipt/],
  ['R45 scope added to an R44 folder',f=>{f.ui.runDir='.run/r44-selection-holes-ui-old';},/R45 keyboard UI receipt/],
  ['UI report outside its declared runDir',f=>{f.ui.runDir='.run/r45-selection-keyboard-ui-another';},/R45 keyboard UI receipt/],
  ['12 anonymous UI checks',f=>{f.ui.checks=f.ui.checks.map((c,i)=>({name:'check '+i,passed:true}));},/check identity/],
  ['12 U checks without K',f=>{f.ui.checks=f.ui.checks.map((c,i)=>({name:'U'+String(i+1).padStart(2,'0')+' legacy',passed:true}));},/check identity/],
  ['duplicate K replacing U',f=>{f.ui.checks[0]=clone(f.ui.checks[7]);},/duplicate check name/],
  ['duplicate U id with different description',f=>{f.ui.checks[0].name='U02 alternate';},/requires exactly U01/],
  ['noncanonical K1',f=>{f.ui.checks[7].name=f.ui.checks[7].name.replace('K01','K1');},/check identity/],
  ['K01evil',f=>{f.ui.checks[7].name=f.ui.checks[7].name.replace('K01 ','K01evil ');},/check identity/],
  ['hidden UI id conflict',f=>{f.ui.checks[7].id='K02';},/conflicting check identity/],
  ['extra UI check',f=>{f.ui.checks.push({name:'K06 extra',passed:true});},/requires exactly 12\/12/],
  ['HTTP 7/8',f=>{f.http.checks.pop();},/requires exactly 8\/8/],
  ['HTTP anonymous 8/8',f=>{f.http.checks=f.http.checks.map((c,i)=>({name:'HTTP '+i,passed:true}));},/check identity/],
  ['HTTP duplicate H id',f=>{f.http.checks[0].name='H02 duplicate';},/requires exactly H01/],
  ['HTTP H09 instead of H08',f=>{f.http.checks[7].name='H09 unexpected';},/check identity/],
  ['failed HTTP startup receipt',f=>{f.http.status='failed';f.http.error='backend startup failed';},/HTTP: status must be passed/],
  ['HTTP receipt with cleanup failure',f=>{f.http.cleanupErrors=['backend not stopped'];},/failure evidence/],
  ['UI skipped check',f=>{f.ui.checks[7].skipped=true;},/did not pass/],
  ['UI page errors',f=>{f.ui.pageErrors=['page error'];},/failure evidence/],
  ['unreleased HTTP port',f=>{f.http.portReleased=false;},/portReleased must be true/],
  ['unreleased UI port',f=>{f.ui.portReleased=false;},/portReleased must be true/],
  ['missing unchanged UI selection',f=>{delete f.ui.selectedBuildUnchanged;},/selectedBuildUnchanged must be true/],
  ['contradictory headless flag',f=>{f.ui.headless=false;},/headless execution/],
  ['contradictory browser headless flag',f=>{f.ui.browser={headless:false};},/headless execution/],
  ['missing headless declaration',f=>{f.ui.limits=[];},/headless execution/]
];
for(const [name,mutate,error] of badCoverage) test('rejects '+name,t=>reject(t,mutate,error));

const badBindings = [
  ['HTTP missing receipt hash',f=>{delete f.http.build.reportSha256;},/missing full-web receipt hash/],
  ['HTTP conflicting receipt hash aliases',f=>{f.http.build.sha256='0'.repeat(64);},/receipt hash mismatch/],
  ['UI conflicting receipt hash aliases',f=>{f.ui.build.reportSha256='0'.repeat(64);},/receipt hash mismatch/],
  ['HTTP different build receipt',f=>{f.http.build.report='.run/other/report.json';},/different full-web receipt/],
  ['UI different build receipt',f=>{f.ui.build.report='.run/other/report.json';},/different full-web receipt/],
  ['HTTP different JAR hash',f=>{f.http.build.jarSha256='0'.repeat(64);},/HTTP: JAR hash mismatch/],
  ['UI different JAR bytes',f=>{f.write('.run/other.jar','wrong');f.ui.build.jar='.run/other.jar';},/UI: JAR hash mismatch/],
  ['mutated candidate JAR',f=>{f.write(f.jar,'changed JAR');},/candidate JAR hash mismatch/],
  ['frozen source changed',f=>{f.write(f.run+'/source/backend/src/main/App.java','changed');},/frozen source copy/],
  ['live backend source changed',f=>{f.write('backend/src/main/App.java','changed');},/Current backend/],
  ['live backend test added',f=>{f.write('backend/src/test/NewTest.java','new');},/Current backend/],
  ['live POM changed',f=>{f.write('backend/pom.xml','changed');},/Current backend/],
  ['migration changed',f=>{f.write('database/migrations/001.sql','changed');},/Current backend/],
  ['contract fixture changed',f=>{f.write('contracts/fixtures/recipe.json','changed');},/Current backend/],
  ['frontend src changed',f=>{f.write('frontend/src/main.ts','changed');},/Current frontend/],
  ['frontend public removed',f=>{fs.unlinkSync(f.file('frontend/public/icon.svg'));},/Current frontend/],
  ['missing generated POM manifest',f=>{const p=f.run+'/source/backend/pom.xml';delete f.build.inputs[p];fs.unlinkSync(f.file(p));},/missing generated\/original POM/],
  ['backend suite hash mismatch',f=>{f.write(f.suite,'changed');},/backend suite: hash mismatch/],
  ['backend test totals mismatch',f=>{f.build.totals.tests++;},/backend totals/],
  ['backend tests skipped',f=>{f.build.totals.skipped=1;},/skipped must be zero/],
  ['frontend tests pending',f=>{f.json(f.run+'/frontend-tests.json',{success:true,numTotalTests:3,numPassedTests:2,numFailedTests:0,numPendingTests:1,numTodoTests:0});},/frontend tests are not all passed/],
  ['missing frontend result',f=>{fs.unlinkSync(f.file(f.run+'/frontend-tests.json'));},/ENOENT/],
  ['missing Worker hashes despite unchanged flags',f=>{delete f.ui.workerSources;},/missing recognizable Worker sources hashes/],
  ['missing bytecode hashes despite unchanged flags',f=>{delete f.ui.workerBytecodeBefore;delete f.ui.workerBytecodeAfter;},/missing recognizable Worker bytecode hashes/],
  ['Worker source changed',f=>{f.write('worker/studio_worker/main.py','changed');},/protected baseline worker/],
  ['Worker bytecode added',f=>{f.write('worker/studio_worker/new.pyc','new');},/protected baseline worker/],
  ['conflicting Worker snapshots',f=>{f.ui.workerSourcesAfter={'main.py':'0'.repeat(64)};},/workerSourcesAfter/],
  ['false Worker source unchanged',f=>{f.ui.workerSourcesUnchanged=false;},/workerSourcesUnchanged must be true/],
  ['false Worker bytecode unchanged',f=>{f.ui.workerBytecodeUnchanged=false;},/workerBytecodeUnchanged must be true/],
  ['missing protected directory evidence',f=>{delete f.http.protectedUnchanged.data;},/missing protectedUnchanged\[data\]/],
  ['false protected directory evidence',f=>{f.ui.protectedUnchanged.data=false;},/must be true/],
  ['historical official data mismatch',f=>{f.build.officialDataBefore['data/official.txt']='0'.repeat(64);},/official data baseline/],
  ['historical target mismatch',f=>{f.build.protectedBefore['backend/target']['backend/target/old.jar']='0'.repeat(64);},/protected baseline backend/],
  ['existing release prefix collision',f=>{f.write(f.destination,'collision');},/refusing overwrite/],
  ['temporary runtime pointer already present',f=>{f.write(f.pointer+'.tmp','unowned temporary pointer');},/temporary pointer already exists/],
  ['source path leaves project',f=>{f.build.webJar.path='../outside.jar';},/Path leaves project/],
  ['receipt path leaves project',f=>{f.args[1]='../outside.json';},/Path leaves project/],
  ['same HTTP and UI receipt',f=>{f.args[2]=f.args[1];},/Three distinct receipts/]
];
for(const [name,mutate,error] of badBindings) test('preserves R44 guard: '+name,t=>reject(t,mutate,error));

function inherit(f) {
  const parentRun='.run/inherited-backend';
  const inherited=clone(f.build); inherited.runDir=parentRun; inherited.inputs={};
  for(const [name,digest] of Object.entries(f.build.inputs)) {
    const destination=name.replace(f.run+'/source/',parentRun+'/source/');
    f.write(destination,fs.readFileSync(f.file(name))); inherited.inputs[destination]=digest;
  }
  const parent=parentRun+'/report.json'; f.json(parent,inherited);
  f.build.backendTestEvidence={kind:'inherited-exact-inputs',report:parent,sha256:f.digest(parent),totals:clone(inherited.totals)};
  f.build.suites=[];
  return {parent,inherited};
}
test('accepts inherited backend tests only for exact frozen backend inputs and totals',t=>{
  const f=fixture(t); inherit(f); f.save(); const {code,report}=execute(f); assert.equal(code,0,report.error); f.assertProtected();
});
test('rejects inherited backend source mismatch even with correct parent receipt hash',t=>reject(t,f=>{
  const {parent,inherited}=inherit(f); const p=inherited.runDir+'/source/backend/src/main/App.java';
  f.write(p,'different parent source'); inherited.inputs[p]=f.digest(p); f.json(parent,inherited); f.build.backendTestEvidence.sha256=f.digest(parent);
},/inherited backend inputs/));
test('rejects inherited backend receipt hash mismatch',t=>reject(t,f=>{inherit(f);f.build.backendTestEvidence.sha256='0'.repeat(64);},/inherited backend receipt: hash mismatch/));
test('rejects inherited backend test totals mismatch',t=>reject(t,f=>{inherit(f);f.build.backendTestEvidence.totals.tests++;},/inherited totals differ/));

for(const [name,mutate,error] of [
  ['frontend source',f=>f.write('frontend/src/main.ts','late change'),/Current frontend/],
  ['HTTP receipt',f=>f.write(f.httpPath,'{}'),/Referenced file changed/],
  ['UI receipt',f=>f.write(f.uiPath,'{}'),/Referenced file changed/],
  ['runtime implementation',f=>f.write('scripts/runtime-build.mjs','late change'),/Referenced file changed/],
  ['Worker source',f=>f.write('worker/studio_worker/main.py','late change'),/Worker|worker/],
  ['candidate JAR',f=>f.write(f.jar,'late change'),/candidate JAR changed/],
  ['release JAR',f=>f.write(f.destination,'late change'),/Release copy hash mismatch/]
]) test('revalidates '+name+' after copy before selection',t=>{
  const f=fixture(t); const {code,report}=execute(f,{afterCopy:mutate});
  assert.equal(code,1);assert.match(report.error,error);assert.equal(f.selectCalls,0);f.assertPointer();f.assertProtected();
});

for(const previous of [true,false]) test('rolls back owned pointer after final verification fails, previous='+previous,t=>{
  const f=fixture(t,{previous}); const {code,report}=execute(f,{afterSelect:f=>f.write('frontend/src/main.ts','late mutation')});
  assert.equal(code,1);assert.equal(f.selectCalls,1);assert.equal(report.selected,false);
  assert.equal(report.rollback.status,'passed');assert.equal(report.rollback.previousPointerRestored,true);
  assert.match(report.error,/Current frontend/);f.assertPointer();f.assertProtected();
});
test('restores owned pointer when runtime resolution fails after selecting',t=>{
  const f=fixture(t);const {code,report}=execute(f,{afterResolve:()=>{throw new Error('injected runtime resolution failure');}});
  assert.equal(code,1);assert.equal(report.rollback.status,'passed');f.assertPointer();f.assertProtected();
});
test('refuses rollback when a concurrent writer owns the pointer',t=>{
  const f=fixture(t);const other=Buffer.from('{"other":"owner"}\n');
  const {code,report}=execute(f,{afterSelect:f=>f.write(f.pointer,other)});
  assert.equal(code,1);assert.equal(report.rollback.status,'failed');assert.match(report.rollback.error,/pointer no longer belongs/);
  assert.deepEqual(fs.readFileSync(f.file(f.pointer)),other);f.assertProtected();
});
test('refuses to select over a concurrent pointer update',t=>{
  const f=fixture(t);const other=Buffer.from('{"other":"owner"}\n');
  const {code,report}=execute(f,{afterCopy:f=>f.write(f.pointer,other)});
  assert.equal(code,1);assert.equal(f.selectCalls,0);assert.match(report.error,/pointer changed concurrently/);
  assert.deepEqual(fs.readFileSync(f.file(f.pointer)),other);f.assertProtected();
});
for(const name of ['data/new-empty','backend/target/new-empty','frontend/dist/new-empty']) test('detects protected empty directory added during selection: '+name,t=>{
  const f=fixture(t);const {code,report}=execute(f,{afterSelect:f=>fs.mkdirSync(f.file(name))});
  assert.equal(code,1);assert.match(report.error,/changed during release/);assert.equal(report.rollback.status,'passed');f.assertPointer();f.assertProtected();
});
test('detects a previously selected JAR mutation and rolls back only the pointer',t=>{
  const f=fixture(t);const {code,report}=execute(f,{afterSelect:f=>f.write(f.oldJar,'external mutation')});
  assert.equal(code,1);assert.match(report.error,/Previously selected JAR changed/);assert.equal(report.rollback.status,'passed');f.assertPointer();
});

for(const [label,name] of [['receipt parent','.run/r45-selection-keyboard-ui-fixture'],['release parent','releases/r45-web'],['protected root','frontend/dist'],['Worker parent','worker/studio_worker']]) {
  test('rejects directory symlink/junction at '+label,t=>{
    const f=fixture(t);const original=f.file(name), target=f.file('link-target');
    if(fs.existsSync(original)) fs.renameSync(original,target); else fs.mkdirSync(target);
    fs.symlinkSync(target,original,process.platform==='win32'?'junction':'dir');
    const {code,report}=execute(f);assert.equal(code,1);assert.match(report.error,/Linked or special path rejected/);
    assert.equal(f.selectCalls,0);f.assertPointer();
  });
}
for(const arg of [['--help'],[],['--unexpected']]) test('CLI '+JSON.stringify(arg)+' never selects or creates a release receipt',t=>{
  const f=fixture(t);f.args=arg;const {code,report}=execute(f);
  assert.equal(code,arg[0]==='--help'?0:1);assert.equal(report,null);assert.equal(f.selectCalls,0);f.assertPointer();f.assertProtected();
});
